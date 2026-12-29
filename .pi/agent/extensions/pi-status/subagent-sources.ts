import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Pluggable data sources for SubagentTracker beyond the legacy
 * `@tintinweb/pi-subagents` lifecycle channels.
 *
 * Sources never import tracker internals: they map raw payloads into
 * SubagentSnapshot-shaped candidates and hand them to a sink, which the
 * tracker normalizes (toSubagentSnapshot) before merging.
 */

/** Source precedence for same-id field merges (lower rank wins conflicts). */
export const SOURCE_RANK = { file: 1, tool: 2, rpc: 3, legacy: 4 } as const;

/** Cap for per-key display metadata retained for synthetic stop records. */
const MAX_SEEN_META = 1000;

export interface SubagentCandidateSink {
	(candidate: unknown, rank: number): void;
}

export interface CoreEventAdapter {
	/** pi.on-style subscription; may return an unsubscribe function. */
	on(event: string, handler: (data: unknown) => void): unknown;
}

interface Bus {
	on(event: string, handler: (data: unknown) => void): unknown;
	emit(event: string, data: unknown): void;
}

// npm:pi-subagents extension/rpc.ts protocol (v1).
export const FLEET_RPC_REQUEST_EVENT = "subagents:rpc:v1:request";
export const FLEET_RPC_READY_EVENT = "subagents:rpc:v1:ready";
export const FLEET_RPC_REPLY_PREFIX = "subagents:rpc:v1:reply:";

const FLEET_RPC_PROTOCOL_VERSION = 1;
const FLEET_RPC_TIMEOUT_MS = 2000;
const DEFAULT_RPC_POLL_MS = 5000;
const DEFAULT_FILE_POLL_MS = 3000;
const DEFAULT_TOOL_NAMES: readonly string[] = [
	"subagent",
	"subagent_wait",
	"subagent_supervisor",
	"Agent",
	"SubagentWorkflow",
];

/** AsyncStatus.state → SubagentSnapshot.status (pi-panel glyph vocabulary). */
const ASYNC_STATE_STATUS = new Map<string, string>([
	["queued", "queued"],
	["running", "running"],
	["complete", "completed"],
	["failed", "failed"],
	["paused", "steered"],
	["stopped", "stopped"],
	["rejected", "error"],
]);
const ASYNC_TERMINAL_STATES = new Set(["complete", "failed", "stopped", "rejected"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function pickString(values: unknown[]): string | undefined {
	for (const value of values) {
		if (isNonEmptyString(value)) return value;
	}
	return undefined;
}

function firstExistingPath(values: unknown[]): string | undefined {
	for (const value of values) {
		if (!isNonEmptyString(value)) continue;
		const path = value.trim();
		if (!path) continue;
		try {
			if (existsSync(path)) return path;
		} catch {
			// An unreadable path is treated like a missing one.
		}
	}
	return undefined;
}

function nonEmpty(value: unknown): string | undefined {
	return isNonEmptyString(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// Fleet RPC source (npm:pi-subagents `subagents:rpc:v1` protocol)
// ---------------------------------------------------------------------------

export interface FleetRpcSourceOptions {
	pollMs?: number;
	timeoutMs?: number;
	requestId?: () => string;
	now?: () => number;
}

/**
 * Map one `SubagentRpcFleetEntry` into a snapshot-shaped candidate.
 * The fleet only lists currently active children, so status is "running".
 */
export function mapFleetEntry(entry: unknown, nowMs: number): Record<string, unknown> | null {
	if (!isRecord(entry)) return null;
	if (!isNonEmptyString(entry.key) || !isNonEmptyString(entry.agent)) return null;
	const startedAt = isFiniteNumber(entry.startedAt) ? entry.startedAt : nowMs;
	const total = isRecord(entry.tokens) && isFiniteNumber(entry.tokens.total) ? entry.tokens.total : 0;
	return {
		id: entry.key,
		type: entry.agent,
		description: isNonEmptyString(entry.goal) ? entry.goal : "",
		status: "running",
		depth: 1,
		startedAt,
		durationMs: Math.max(0, nowMs - startedAt),
		...(total > 0 ? { tokens: { total } } : {}),
	};
}

/**
 * Extract fleet entries from an RPC reply. The `status` method answers
 * `{ success: true, data: { ...statusData, fleet: SubagentRpcFleetStatus } }`;
 * a flat `data.entries` shape is tolerated defensively.
 */
export function extractFleetEntries(data: unknown): unknown[] {
	if (!isRecord(data) || data.success !== true) return [];
	const payload = isRecord(data.data) ? data.data : null;
	if (!payload) return [];
	const fleet = isRecord(payload.fleet) ? payload.fleet : payload;
	if (!isRecord(fleet) || !Array.isArray(fleet.entries)) return [];
	return fleet.entries.filter(isRecord);
}

/**
 * Poll npm:pi-subagents fleet status over its event-bus RPC. Queries fire on
 * start, on the plugin's `ready` broadcast, and on an interval. Requests that
 * get no reply in time are cleaned up silently, so the source degrades to a
 * no-op when the plugin is not loaded.
 *
 * Fleet entries are *active* children only; when a key disappears from the
 * fleet we synthesize a "stopped" record so the tracker does not keep stale
 * running entries forever. When the plugin truncates the fleet (>16 active
 * children) we do not synthesize stops, because the missing keys may simply
 * be omitted.
 *
 * Note: the plugin itself already filters the fleet to the current session,
 * so this source does not apply an additional session filter.
 */
export function startFleetRpcSource(
	bus: Bus,
	sink: SubagentCandidateSink,
	options: FleetRpcSourceOptions = {},
): () => void {
	const requestIdFn = options.requestId ?? randomUUID;
	const timeoutMs = options.timeoutMs ?? FLEET_RPC_TIMEOUT_MS;
	const pollMs = Math.max(0, options.pollMs ?? DEFAULT_RPC_POLL_MS);
	const now = options.now ?? Date.now;
	let pendingOff: (() => void) | null = null;
	let pendingTimer: ReturnType<typeof setTimeout> | undefined;
	const seenKeys = new Set<string>();
	const lastFleet = new Map<string, string>();
	/** Last display metadata per key, so a synthesized stop is not a blank row. */
	const seenMeta = new Map<string, { type: string; description: string }>();

	const finishPending = (): void => {
		if (pendingTimer !== undefined) {
			clearTimeout(pendingTimer);
			pendingTimer = undefined;
		}
		if (pendingOff) {
			try {
				pendingOff();
			} catch {
				// Unsubscribing must not break the reply path.
			}
			pendingOff = null;
		}
	};

	const query = (): void => {
		finishPending();
		const requestId = requestIdFn();
		const off = bus.on(`${FLEET_RPC_REPLY_PREFIX}${requestId}`, (data: unknown) => {
			finishPending();
			try {
				const entries = extractFleetEntries(data);
				const at = now();
				const nextKeys = new Set<string>();
				let truncated = false;
				const fleetEnvelope = isRecord(data) && isRecord(data.data) ? data.data : null;
				const fleetData = isRecord(fleetEnvelope) && isRecord(fleetEnvelope.fleet) ? fleetEnvelope.fleet : null;
				if (fleetData && isFiniteNumber(fleetData.totalActive) && isFiniteNumber(fleetData.omitted)) {
					truncated = fleetData.totalActive > entries.length;
				}
				for (const entry of entries) {
					const candidate = mapFleetEntry(entry, at);
					if (!candidate) continue;
					if (isNonEmptyString(candidate.id)) {
						nextKeys.add(candidate.id);
						seenMeta.set(candidate.id, {
							type: typeof candidate.type === "string" ? candidate.type : "",
							description: typeof candidate.description === "string" ? candidate.description : "",
						});
						if (seenMeta.size > MAX_SEEN_META) {
							for (const metaKey of seenMeta.keys()) {
								seenMeta.delete(metaKey);
								if (seenMeta.size <= MAX_SEEN_META) break;
							}
						}
					}
					// Skip unchanged re-emissions (durationMs grows every poll and
					// would otherwise trigger a republish on every tick).
					const { durationMs: _ignored, ...stable } = candidate;
					const signature = JSON.stringify(stable);
					if (lastFleet.get(candidate.id as string) === signature) continue;
					lastFleet.set(candidate.id as string, signature);
					sink(candidate, SOURCE_RANK.rpc);
				}
				// Keys that disappeared from the fleet are synthetic-stopped, unless the
				// fleet is truncated (then we cannot tell which keys are still active).
				if (!truncated) {
					for (const key of seenKeys) {
						if (nextKeys.has(key)) continue;
						seenKeys.delete(key);
						lastFleet.delete(key);
						// Keep the key's display metadata so the synthesized stop is
						// not a blank row; it is overwritten when the key reappears.
						const meta = seenMeta.get(key) ?? { type: "", description: "" };
						sink(
							{
								id: key,
								type: meta.type,
								description: meta.description,
								status: "stopped",
								depth: 1,
								startedAt: at,
								completedAt: at,
								durationMs: 0,
							},
							SOURCE_RANK.rpc,
						);
					}
					seenKeys.clear();
				}
				// While truncated, keep previously seen keys: they may simply be
				// omitted from the bounded window, not finished.
				for (const key of nextKeys) seenKeys.add(key);
			} catch {
				// One malformed reply must not break the poll loop.
			}
		});
		pendingOff = typeof off === "function" ? off : null;
		pendingTimer = setTimeout(finishPending, timeoutMs);
		pendingTimer.unref?.();
		try {
			bus.emit(FLEET_RPC_REQUEST_EVENT, {
				version: FLEET_RPC_PROTOCOL_VERSION,
				requestId,
				method: "status",
			});
		} catch {
			finishPending();
		}
	};

	const offReady = bus.on(FLEET_RPC_READY_EVENT, () => {
		try {
			query();
		} catch {
			// One failed ready-triggered query must not kill the source.
		}
	});
	query();
	const timer = pollMs > 0 ? setInterval(query, pollMs) : undefined;
	timer?.unref?.();

	return () => {
		finishPending();
		if (timer !== undefined) clearInterval(timer);
		try {
			if (typeof offReady === "function") offReady();
		} catch {
			// Unsubscribing must not break disposal.
		}
	};
}

// ---------------------------------------------------------------------------
// Async run file source (os.tmpdir()/pi-subagents-*/async-subagent-runs)
// ---------------------------------------------------------------------------

export interface AsyncFileSourceOptions {
	roots: readonly string[];
	pollMs?: number;
	now?: () => number;
	/** Only accept status files whose `sessionId` equals this value. */
	sessionId?: string;
}

/**
 * Locate the child session file for an async run. `steps[].sessionFile` names
 * the child session directly (workflow steps name their child; single-mode
 * runs name the executor session); when no step carries an existing path, the
 * run's top-level `sessionFile` is used if it exists and differs from the
 * parent, then the plugin's workflow layout
 * `<parentDir>/<parentStem>/<runId>/run-0/session.jsonl` is derived.
 *
 * The top-level `sessionId` field always names the PARENT session file, so it
 * is never used as the record's sessionFile and any candidate equal to it is
 * rejected — a parent path would make the web click-through resolve to the
 * already-selected parent session and look dead.
 */
function childSessionFile(raw: Record<string, unknown>, runId: string): string | undefined {
	const parentPath = nonEmpty(raw.sessionId)?.trim();
	const usable = (value: unknown): string | undefined => {
		const path = nonEmpty(value)?.trim();
		if (!path || !path.endsWith(".jsonl") || (parentPath !== undefined && path === parentPath)) {
			return undefined;
		}
		try {
			return existsSync(path) ? path : undefined;
		} catch {
			return undefined;
		}
	};
	const steps = Array.isArray(raw.steps) ? raw.steps : [];
	const fromSteps = firstExistingPath(
		steps
			.map((step) => (isRecord(step) ? step.sessionFile : undefined))
			.filter((path) => path !== undefined && (parentPath === undefined || path.trim() !== parentPath)),
	);
	if (fromSteps !== undefined) return fromSteps;
	const topLevel = usable(raw.sessionFile);
	if (topLevel !== undefined) return topLevel;
	if (!parentPath || !parentPath.endsWith(".jsonl")) return undefined;
	const stem = basename(parentPath).replace(/\.jsonl$/, "");
	if (!stem) return undefined;
	const derived = join(dirname(parentPath), stem, runId, "run-0", "session.jsonl");
	try {
		return existsSync(derived) ? derived : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Map one on-disk `AsyncStatus` (async-subagent-runs/<run>/status.json) into a
 * snapshot-shaped candidate. The id is always the run id so it correlates with
 * the tool-event source, which keys by `details.asyncId`/`details.runId`.
 */
export function mapAsyncStatus(raw: unknown): Record<string, unknown> | null {
	if (!isRecord(raw)) return null;
	const id = isNonEmptyString(raw.runId) ? raw.runId : isNonEmptyString(raw.toolCallId) ? raw.toolCallId : null;
	if (!id || !isFiniteNumber(raw.startedAt)) return null;
	const state = typeof raw.state === "string" ? raw.state : "";
	const status = ASYNC_STATE_STATUS.get(state) ?? "running";
	const terminal = ASYNC_TERMINAL_STATES.has(state);
	const endedAt = isFiniteNumber(raw.endedAt) ? raw.endedAt : undefined;
	const completedAt = terminal && endedAt !== undefined ? endedAt : undefined;
	const steps = Array.isArray(raw.steps) ? raw.steps.filter(isRecord) : [];
	const total = isRecord(raw.totalTokens) && isFiniteNumber(raw.totalTokens.total) ? raw.totalTokens.total : 0;
	const workflowId = isNonEmptyString(raw.parentWorkflowRunId)
		? raw.parentWorkflowRunId
		: isNonEmptyString(raw.workflowKey)
			? raw.workflowKey
			: undefined;
	const sessionFile = childSessionFile(raw, id);
	return {
		id,
		type: pickString(steps.map((step) => step.agent)) ?? (isNonEmptyString(raw.mode) ? raw.mode : ""),
		description: pickString(steps.map((step) => step.description)) ?? "",
		status,
		depth: raw.isNested === true ? 2 : 1,
		startedAt: raw.startedAt,
		...(completedAt !== undefined ? { completedAt } : {}),
		durationMs: endedAt !== undefined && endedAt > raw.startedAt ? endedAt - raw.startedAt : 0,
		...(total > 0 ? { tokens: { total } } : {}),
		...(isNonEmptyString(raw.error) ? { error: raw.error } : {}),
		...(sessionFile !== undefined ? { sessionFile } : {}),
		...(workflowId !== undefined ? { workflowId } : {}),
	};
}

interface SeenRun {
	startedAt: number;
	terminal: boolean;
	type?: string;
	description?: string;
}

/**
 * Poll every `pi-subagents-*` temp scope for async run status files. Missing
 * scopes are swallowed per item. A run whose status.json disappears while
 * non-terminal is marked "stopped" so a killed child never lingers as running.
 * Temp scopes are machine-wide, so `options.sessionId` (the current session
 * file path) is required: if it is missing or empty the source emits nothing
 * (fail-closed). Unchanged candidates are not re-emitted to avoid republish
 * churn on every poll.
 */
export function startAsyncFileSource(sink: SubagentCandidateSink, options: AsyncFileSourceOptions): () => void {
	const pollMs = Math.max(0, options.pollMs ?? DEFAULT_FILE_POLL_MS);
	const now = options.now ?? Date.now;
	const seen = new Map<string, SeenRun>();
	const lastEmitted = new Map<string, string>();
	const sessionId = options.sessionId?.trim() || undefined;

	const pruneMaps = (): void => {
		// Cap auxiliary memory for long-running sessions. Evict oldest terminal
		// records first; if that is not enough, drop oldest non-terminal entries.
		const MAX_AUX = 1000;
		if (seen.size <= MAX_AUX && lastEmitted.size <= MAX_AUX) return;
		const entries = [...seen.entries()]
			.map(([id, info]) => ({ id, info, at: info.terminal ? info.startedAt : Number.MAX_SAFE_INTEGER }))
			.sort((a, b) => a.at - b.at);
		let toDelete = Math.max(0, seen.size - MAX_AUX);
		for (const { id } of entries) {
			if (toDelete <= 0) break;
			seen.delete(id);
			lastEmitted.delete(id);
			toDelete--;
		}
	};

	const scan = (): void => {
		if (!sessionId) return;
		const present = new Set<string>();
		const attempted = new Set<string>();
		for (const root of options.roots) {
			let scopes: string[];
			try {
				scopes = readdirSync(root, { withFileTypes: true })
					.filter((entry) => entry.isDirectory() && entry.name.startsWith("pi-subagents-"))
					.map((entry) => entry.name);
			} catch {
				continue;
			}
			for (const scope of scopes) {
				const runsDir = join(root, scope, "async-subagent-runs");
				let runs: string[];
				try {
					runs = readdirSync(runsDir, { withFileTypes: true })
						.filter((entry) => entry.isDirectory())
						.map((entry) => entry.name);
				} catch {
					continue;
				}
				for (const run of runs) {
					const runDir = join(runsDir, run);
					let raw: unknown;
					try {
						raw = JSON.parse(readFileSync(join(runDir, "status.json"), "utf8"));
					} catch (error) {
						// If the run directory still exists but we cannot read/parse
						// its status, do not treat the run as disappeared.
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
							attempted.add(run);
						}
						continue;
					}
					const rawSessionId = isRecord(raw) && isNonEmptyString(raw.sessionId) ? raw.sessionId : "";
					if (rawSessionId !== sessionId) continue;
					const candidate = mapAsyncStatus(raw);
					if (!candidate || !isNonEmptyString(candidate.id) || !isFiniteNumber(candidate.startedAt)) continue;
					const id = candidate.id;
					present.add(id);
					const rawState = isRecord(raw) && typeof raw.state === "string" ? raw.state : "";
					seen.set(id, {
						startedAt: candidate.startedAt,
						terminal: ASYNC_TERMINAL_STATES.has(rawState),
						...(nonEmpty(candidate.type) !== undefined ? { type: nonEmpty(candidate.type) } : {}),
						...(nonEmpty(candidate.description) !== undefined
							? { description: nonEmpty(candidate.description) }
							: {}),
					});
					const signature = JSON.stringify(candidate);
					if (lastEmitted.get(id) === signature) continue;
					lastEmitted.set(id, signature);
					sink(candidate, SOURCE_RANK.file);
				}
			}
		}
		for (const [id, info] of [...seen]) {
			if (present.has(id) || info.terminal || attempted.has(id)) continue;
			seen.delete(id);
			lastEmitted.delete(id);
			const completedAt = now();
			// Retain the run's display metadata so the synthesized stop is not a
			// blank row in the sidebar.
			sink(
				{
					id,
					type: info.type ?? "",
					description: info.description ?? "",
					status: "stopped",
					depth: 1,
					startedAt: info.startedAt,
					completedAt,
					durationMs: Math.max(0, completedAt - info.startedAt),
				},
				SOURCE_RANK.file,
			);
		}
		pruneMaps();
	};

	scan();
	const timer = pollMs > 0 ? setInterval(scan, pollMs) : undefined;
	timer?.unref?.();
	return () => {
		if (timer !== undefined) clearInterval(timer);
	};
}

// ---------------------------------------------------------------------------
// Core tool-event fallback source (pi.on tool_execution_*)
// ---------------------------------------------------------------------------

export interface ToolEventSourceOptions {
	names?: readonly string[];
	now?: () => number;
}

function summarizeToolResult(result: unknown): string {
	if (typeof result === "string" && result.trim()) return truncate(result.trim(), 300);
	if (isRecord(result)) {
		const text = result.text ?? result.output;
		if (typeof text === "string" && text.trim()) return truncate(text.trim(), 300);
		try {
			return truncate(JSON.stringify(result), 300);
		} catch {
			// fall through to the generic message
		}
	}
	return "tool call failed";
}

/**
 * Observe in-process subagent-ish tool calls through pi core events as a
 * last-resort source when neither the plugin RPC nor async run files are
 * available. `tool_execution_update` is deliberately ignored (too noisy).
 *
 * Only the end event is ingested, but we cache the tool args from the start
 * event so the completed record carries agent/type and description. The run
 * id comes from `result.details.asyncId`/`runId`, which correlates with the
 * file source; the same async run therefore appears as one record.
 */
export function startToolEventSource(
	core: CoreEventAdapter,
	sink: SubagentCandidateSink,
	options: ToolEventSourceOptions = {},
): () => void {
	const names = new Set(options.names ?? DEFAULT_TOOL_NAMES);
	const now = options.now ?? Date.now;
	const offs: Array<() => void> = [];
	const track = (off: unknown): void => {
		if (typeof off === "function") offs.push(off);
	};
	interface StartArgs {
		agent?: string;
		task?: string;
	}
	const startArgs = new Map<string, StartArgs>();
	const MAX_START_ARGS = 1000;

	const pruneStartArgs = (): void => {
		if (startArgs.size <= MAX_START_ARGS) return;
		// Map iteration order is insertion order; delete the oldest half.
		const toDelete = startArgs.size - MAX_START_ARGS;
		let deleted = 0;
		for (const key of startArgs.keys()) {
			if (deleted >= toDelete) break;
			startArgs.delete(key);
			deleted++;
		}
	};

	track(
		core.on("tool_execution_start", (data: unknown) => {
			try {
				if (!isRecord(data) || !isNonEmptyString(data.toolCallId)) return;
				if (!names.has(data.toolName as string)) return;
				const args = isRecord(data.args) ? data.args : {};
				const agent = isNonEmptyString(args.agent) ? args.agent : undefined;
				const task = isNonEmptyString(args.task)
					? args.task
					: isNonEmptyString(args.goal)
						? args.goal
						: isNonEmptyString(args.objective)
							? args.objective
							: undefined;
				startArgs.set(data.toolCallId, { agent, task });
				pruneStartArgs();
			} catch {
				// One malformed start must not break other listeners.
			}
		}),
	);

	track(
		core.on("tool_execution_end", (data: unknown) => {
			try {
				if (!isRecord(data) || !isNonEmptyString(data.toolCallId)) return;
				if (!names.has(data.toolName as string)) return;
				const isError = data.isError === true;
				const details = isRecord(data.result) ? (data.result.details as Record<string, unknown> | undefined) : undefined;
				const id = isNonEmptyString(details?.asyncId)
					? (details!.asyncId as string)
					: isNonEmptyString(details?.runId)
						? (details!.runId as string)
							: data.toolCallId;
				const durationMs =
					isFiniteNumber(data.durationMs) && data.durationMs >= 0 ? data.durationMs : undefined;
				const endedAt = now();
				const cached = startArgs.get(data.toolCallId);
				startArgs.delete(data.toolCallId);
				const argsAgent = nonEmpty(cached?.agent);
				const task = nonEmpty(cached?.task);
				sink(
					{
						id,
						// The agent name from the start args is the meaningful type;
						// fall back to the tool name so the row is never blank.
						type: argsAgent ?? (isNonEmptyString(data.toolName) ? data.toolName : ""),
						description: truncate(task ?? argsAgent ?? "", 200),
						status: isError ? "error" : "completed",
						depth: 1,
						startedAt: durationMs !== undefined ? Math.max(0, endedAt - durationMs) : endedAt,
						completedAt: endedAt,
						durationMs: durationMs ?? 0,
						...(isError ? { error: summarizeToolResult(data.result) } : {}),
					},
					SOURCE_RANK.tool,
				);
			} catch {
				// One malformed end must not break other listeners.
			}
		}),
	);

	return () => {
		for (const off of offs.splice(0)) {
			try {
				off();
			} catch {
				// One failing unsubscribe must not leak the rest.
			}
		}
	};
}
