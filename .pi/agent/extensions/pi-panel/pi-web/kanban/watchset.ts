/**
 * pi-panel.kanban — filesystem watchers for one board stream subscriber.
 *
 * A `board` stream client needs to hear about every write that could change
 * its payload:
 *   - the kanban root (`projects.json`: a project registered / renamed);
 *   - `<root>/boards` (a board directory appearing or disappearing);
 *   - every watched board (`kanban/watch.ts` `watchBoardProject`: items,
 *     comments, meta, events).
 *
 * `sync(projectIds)` narrows the board watchers to the projects the current
 * view looks at; a board whose directory does not exist yet has an inactive
 * watcher and is re-created on the next `sync` (the `boards` watcher is what
 * makes that next sync happen).
 *
 * Bursts of filesystem events are coalesced into one `onChange(changed)` call
 * per debounce window. `close()` stops everything and drops a pending call.
 */
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { BOARD_LOCK_FILE } from "../../kanban/io.ts";
import { watchBoardProject, type BoardWatcher } from "../../kanban/watch.ts";

export const WATCHSET_COALESCE_MS = 25;

export interface BoardWatchSetOptions {
	/** coalescing window in milliseconds (default 25) */
	debounceMs?: number;
}

export interface BoardWatchSet {
	/** Watch exactly these project boards (plus the root/boards directories). */
	sync(projectIds: readonly string[]): void;
	close(): void;
	/** project ids currently watched (re-created lazily when their board appears) */
	readonly projects: string[];
	/** true while at least one directory is being watched */
	readonly active: boolean;
}

export function createBoardWatchSet(
	root: string,
	onChange: (changed: string[]) => void,
	opts: BoardWatchSetOptions = {},
): BoardWatchSet {
	const debounceMs =
		typeof opts.debounceMs === "number" && Number.isFinite(opts.debounceMs) && opts.debounceMs >= 0
			? opts.debounceMs
			: WATCHSET_COALESCE_MS;
	const boardWatchers = new Map<string, BoardWatcher>();
	const dirWatchers = new Map<string, FSWatcher>();
	const pending = new Set<string>();
	let closed = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const fire = (): void => {
		timer = null;
		if (closed) return;
		const changed = [...pending].sort();
		pending.clear();
		try {
			onChange(changed);
		} catch {
			// a listener failure must not take the watcher set down
		}
	};

	const schedule = (name: string): void => {
		if (closed) return;
		if (name.endsWith(BOARD_LOCK_FILE)) return; // lock files are noise
		pending.add(name);
		if (timer !== null) clearTimeout(timer);
		timer = setTimeout(fire, debounceMs);
	};

	const attachDir = (key: string, dir: string): void => {
		if (closed || dirWatchers.has(key)) return;
		try {
			const watcher = watch(dir, { persistent: false }, (_event, filename) => {
				const name = typeof filename === "string" ? filename : "";
				schedule(name.length > 0 ? `${key}/${name}` : key);
			});
			watcher.on("error", () => {
				try {
					watcher.close();
				} catch {
					// best effort
				}
				dirWatchers.delete(key);
			});
			dirWatchers.set(key, watcher);
		} catch {
			// missing directory or unsupported watch — retried on the next sync
		}
	};

	const ensureDirWatchers = (): void => {
		attachDir("root", root);
		attachDir("boards", join(root, "boards"));
	};

	const closeBoard = (projectId: string): void => {
		const watcher = boardWatchers.get(projectId);
		if (!watcher) return;
		boardWatchers.delete(projectId);
		try {
			watcher.close();
		} catch {
			// best effort
		}
	};

	const openBoard = (projectId: string): void => {
		const watcher = watchBoardProject(root, projectId, (changed) => {
			for (const name of changed) schedule(`${projectId}/${name}`);
		});
		boardWatchers.set(projectId, watcher);
	};

	ensureDirWatchers();

	return {
		sync(projectIds: readonly string[]): void {
			if (closed) return;
			ensureDirWatchers();
			const wanted = new Set(projectIds);
			for (const [projectId, watcher] of [...boardWatchers]) {
				// an inactive watcher belongs to a board that did not exist yet: re-create it
				if (!wanted.has(projectId) || !watcher.active) closeBoard(projectId);
			}
			for (const projectId of wanted) {
				if (boardWatchers.has(projectId)) continue;
				openBoard(projectId);
			}
		},
		close(): void {
			if (closed) return;
			closed = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			for (const projectId of [...boardWatchers.keys()]) closeBoard(projectId);
			for (const watcher of dirWatchers.values()) {
				try {
					watcher.close();
				} catch {
					// best effort
				}
			}
			dirWatchers.clear();
			pending.clear();
		},
		get projects(): string[] {
			return [...boardWatchers.keys()].sort();
		},
		get active(): boolean {
			if (closed) return false;
			if (dirWatchers.size > 0) return true;
			for (const watcher of boardWatchers.values()) if (watcher.active) return true;
			return false;
		},
	};
}
