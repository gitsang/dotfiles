/**
 * pi-panel.kanban — pi-web plugin server facet.
 *
 * Runs trusted inside the pi-web daemon and reads/writes the kanban store in
 * `pi-panel/kanban/*` directly (same files the CLI/agent side uses, in the same
 * process, so no extra daemon or socket is introduced). The storage root comes
 * from the same config layers as pi-panel's kanban config: `kanban.directory`
 * in `~/.pi/agent/pi-panel.json` merged with the extension's `config.json`,
 * defaulting to `resolveKanbanDir()` (`~/.pi/agent/kanban`).
 *
 * Registers:
 *   RPC    `board` `projects` `item` `create` `update` `move` `claim` `release`
 *          `comment` `link` `unlink` `parent` `archive` — handled by `rpc.ts`;
 *          every response is structured (`{ ok: true, … }` / `{ ok: false, code, error }`).
 *   Stream `board`  ?scope=project|all&project=&cwd=&q=&assignee=&label=… —
 *          `event: board` with the same payload the `board` RPC returns, pushed
 *          whenever a watched board or the project registry changes (content
 *          deduped per connection; no change, no frame).
 *
 * The browser talks to a local daemon as the local user, so mutations are
 * recorded as `human:$USER` (see `rpc.ts`). No child processes are spawned.
 */
import { humanActor } from "../../kanban/model.ts";
import { loadKanbanConfig } from "../../kanban/config.ts";
import { handleKanbanRpc, KANBAN_RPC_METHODS, type KanbanRpcDeps, type RpcResult } from "./rpc.ts";
import { createBoardWatchSet } from "./watchset.ts";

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

/** Coalesce a burst of watcher callbacks into one render/send pass. */
const WAKE_DEBOUNCE_MS = 15;

// ---------------------------------------------------------------------------
// Kanban storage root
// ---------------------------------------------------------------------------

/**
 * Kanban root + auto-registration flag from pi-panel's `kanban` config block
 * (global `~/.pi/agent/pi-panel.json` then the extension's `config.json`; the
 * daemon has no project cwd, so the project layer is not consulted).
 */
export function resolveKanbanDeps(): KanbanRpcDeps {
	const config = loadKanbanConfig({ isProjectTrusted: false });
	return {
		root: config.directory,
		autoRegisterProjects: config.autoRegisterProjects,
		actor: humanActor(),
	};
}

// ---------------------------------------------------------------------------
// Stream query → board RPC params
// ---------------------------------------------------------------------------

/** Flatten an SSE query into the `board` RPC params (the same shape the RPC takes). */
export function paramsFromQuery(query: Record<string, string | undefined>): Record<string, unknown> {
	const params: Record<string, unknown> = { scope: query.scope === "all" ? "all" : "project" };
	if (query.project) params.project = query.project;
	if (query.cwd) params.cwd = query.cwd;
	const filter: Record<string, unknown> = {};
	if (query.q) filter.q = query.q;
	if (query.assignee) filter.assignee = query.assignee;
	if (query.label) filter.label = query.label;
	if (query.status) filter.status = query.status;
	if (query.includeArchived === "1" || query.includeArchived === "true") filter.includeArchived = true;
	if (Object.keys(filter).length > 0) params.filter = filter;
	return params;
}

/** The project boards a payload depends on (what the watcher set has to watch). */
export function watchedProjectsOf(result: RpcResult): string[] {
	if (result.ok !== true) return [];
	const payload = result as {
		scope?: unknown;
		project?: unknown;
		projects?: unknown;
	};
	if (payload.scope === "all") {
		const projects = Array.isArray(payload.projects) ? payload.projects : [];
		return projects
			.map((entry) => (entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined))
			.filter((id): id is string => typeof id === "string" && id.length > 0);
	}
	return typeof payload.project === "string" && payload.project.length > 0 ? [payload.project] : [];
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export async function activate(ctx: PluginServerContext): Promise<() => void> {
	const deps = resolveKanbanDeps();
	/** Per-client cleanups so activation disposal tears down every open stream. */
	const activeClients = new Set<() => void>();
	const disposers: Array<() => void> = [];
	let disposed = false;

	for (const method of KANBAN_RPC_METHODS) {
		disposers.push(
			ctx.rpc.register(method, (params) => {
				if (disposed) return { ok: false, code: "disposed", error: "plugin disposed" };
				return handleKanbanRpc(method, params, deps);
			}),
		);
	}

	disposers.push(
		ctx.events.stream("board", (client, req) => {
			const query: Record<string, string | undefined> = {
				...(req?.query ?? {}),
				...(client.query ?? {}),
			};
			const params = paramsFromQuery(query);
			let lastJson = "";
			let seq = 0;
			let closed = false;
			let wakeTimer: ReturnType<typeof setTimeout> | null = null;

			const watchers = createBoardWatchSet(deps.root, () => wake());

			function render(): void {
				if (closed) return;
				let result: RpcResult;
				try {
					result = handleKanbanRpc("board", params, deps);
				} catch (error) {
					result = {
						ok: false,
						code: "exception",
						error: error instanceof Error ? error.message : String(error),
					};
				}
				try {
					watchers.sync(watchedProjectsOf(result));
				} catch {
					// a watcher failure must never stop the frame
				}
				const json = JSON.stringify(result);
				if (json === lastJson) return;
				lastJson = json;
				seq += 1;
				try {
					client.send("board", { seq, ...result });
				} catch {
					cleanup();
				}
			}

			function wake(): void {
				if (closed || wakeTimer !== null) return;
				wakeTimer = setTimeout(() => {
					wakeTimer = null;
					render();
				}, WAKE_DEBOUNCE_MS);
			}

			function cleanup(): void {
				if (closed) return;
				closed = true;
				if (wakeTimer !== null) {
					clearTimeout(wakeTimer);
					wakeTimer = null;
				}
				try {
					watchers.close();
				} catch {
					// ignore
				}
				activeClients.delete(cleanup);
			}

			if (client.closed || disposed) {
				cleanup();
				return cleanup;
			}
			activeClients.add(cleanup);
			client.onClose(() => cleanup());

			// The first frame is sent right after registration.
			render();

			return cleanup;
		}),
	);

	ctx.log.info(`pi-panel.kanban activated (kanban root: ${deps.root})`);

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
		for (const dispose of disposers.reverse()) {
			try {
				dispose();
			} catch {
				// ignore
			}
		}
		disposers.length = 0;
		ctx.log.info("pi-panel.kanban disposed");
	};
}
