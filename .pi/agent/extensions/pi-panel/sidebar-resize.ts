/**
 * Keeps the sidebar pane at its configured column width when its tmux window is
 * resized. tmux distributes a window resize across panes, which shrinks or grows
 * the sidebar; a per-window `window-resized` hook resizes it back.
 */

// tmux hook arrays are numerically indexed. A fixed high index gives pi-panel
// one slot per window that can be replaced without touching user hooks (which
// normally use low indexes) and without appending duplicates.
export const SIDEBAR_RESIZE_HOOK = "window-resized[9999]";

/** tmux argv that installs the fixed-width resize hook for one sidebar pane. */
export function sidebarResizeHookArgs(
	windowId: string,
	paneId: string,
	width: number,
): string[] {
	const columns = Math.max(1, Math.trunc(width));
	return [
		"set-hook",
		"-w",
		"-t",
		windowId,
		SIDEBAR_RESIZE_HOOK,
		`resize-pane -t ${paneId} -x ${columns}`,
	];
}
