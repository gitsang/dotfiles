/**
 * kanban/watch — a debounced filesystem watcher for one board, the way
 * sidebar-state.ts subscribes to its store: `fs.watch` on the board directory
 * and its `items/` directory, coalescing a burst of writes into one callback.
 *
 * A missing board (or `items/`) directory is NOT an error: the watcher starts
 * on whatever exists, re-arms the `items/` watch when that directory appears,
 * and a board that never exists simply reports `active === false` and closes
 * cleanly. Listener failures never break the watcher.
 */
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { ITEMS_DIR, boardPaths } from "./io.ts";

export const WATCH_DEBOUNCE_MS = 30;

export interface BoardWatcher {
	/** stop watching and drop any pending callback */
	close(): void;
	/** true while at least one directory is being watched */
	readonly active: boolean;
}

export interface WatchBoardOptions {
	/** coalescing window in milliseconds (default 30) */
	debounceMs?: number;
}

/**
 * Watch a board directory (and its items/) for changes. `onChange` receives the
 * changed relative names, sorted and de-duplicated, once per debounce window.
 */
export function watchBoard(
	boardDir: string,
	onChange: (changed: string[]) => void,
	opts: WatchBoardOptions = {},
): BoardWatcher {
	const debounceMs =
		typeof opts.debounceMs === "number" && Number.isFinite(opts.debounceMs) && opts.debounceMs >= 0
			? opts.debounceMs
			: WATCH_DEBOUNCE_MS;
	const pending = new Set<string>();
	const watchers: FSWatcher[] = [];
	let closed = false;
	let timer: NodeJS.Timeout | null = null;
	let itemsWatched = false;

	const fire = (): void => {
		timer = null;
		if (closed) return;
		const changed = [...pending].sort();
		pending.clear();
		try {
			onChange(changed);
		} catch {
			// a listener failure must not take the watcher down
		}
	};

	const schedule = (name: string): void => {
		if (closed) return;
		pending.add(name);
		if (timer !== null) clearTimeout(timer);
		timer = setTimeout(fire, debounceMs);
	};

	const attach = (dir: string, prefix: string): boolean => {
		try {
			const watcher = watch(dir, { persistent: false }, (_event, filename) => {
				const name = typeof filename === "string" ? filename : "";
				if (prefix === "" && name === ITEMS_DIR) ensureItemsWatcher();
				schedule(prefix === "" ? name : join(prefix, name));
			});
			watcher.on("error", () => {
				try {
					watcher.close();
				} catch {
					// best effort
				}
			});
			watchers.push(watcher);
			return true;
		} catch {
			// directory missing or watch unsupported — tolerated
			return false;
		}
	};

	const ensureItemsWatcher = (): void => {
		if (closed || itemsWatched) return;
		itemsWatched = attach(join(boardDir, ITEMS_DIR), ITEMS_DIR);
	};

	attach(boardDir, "");
	ensureItemsWatcher();

	return {
		close(): void {
			if (closed) return;
			closed = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			for (const watcher of watchers) {
				try {
					watcher.close();
				} catch {
					// best effort
				}
			}
			watchers.length = 0;
		},
		get active(): boolean {
			return !closed && watchers.length > 0;
		},
	};
}

/** Watch `boards/<projectId>` under a kanban root. */
export function watchBoardProject(
	root: string,
	projectId: string,
	onChange: (changed: string[]) => void,
	opts: WatchBoardOptions = {},
): BoardWatcher {
	return watchBoard(boardPaths(root, projectId).boardDir, onChange, opts);
}
