/**
 * Keeps the sidebar pane pinned as a fixed-width, full-height left column and
 * out of pane-wide operations:
 * - a per-window `window-resized` hook restores its configured column width
 *   when the tmux window is resized (tmux otherwise shares the resize across
 *   panes);
 * - a per-window `window-layout-changed` hook restores the width after layout
 *   commands (`select-layout`, `resize-pane`, splits, ...) and, when a layout
 *   stacks the sidebar as a full-width row (`tiled`, `even-vertical`,
 *   `main-horizontal`, ...), re-opens it as the full-height left column again
 *   (`break-pane` + `join-pane -hbfd`); both hooks skip while a pane is zoomed
 *   because resizing would unzoom the window;
 * - the pane option `synchronize-panes off` keeps `synchronize-panes on`
 *   windows from duplicating keystrokes into the sidebar;
 * - `@pi_sidebar_guard` records the guard version + width so `ensure-all` can
 *   repair panes created by an older pi-panel (or with an older width) once.
 */

// tmux hook arrays are numerically indexed. A fixed high index gives pi-panel
// one slot per window that can be replaced without touching user hooks (which
// normally use low indexes) and without appending duplicates.
export const SIDEBAR_RESIZE_HOOK = "window-resized[9999]";
export const SIDEBAR_LAYOUT_HOOK = "window-layout-changed[9999]";
export const SIDEBAR_GUARD_OPTION = "@pi_sidebar_guard";
export const SIDEBAR_GUARD_VERSION = 3;
export const SIDEBAR_SYNC_OPTION = "synchronize-panes";

function clampedWidth(width: number): number {
	return Math.max(1, Math.trunc(width));
}

/** Only run the hook command while no pane of the window is zoomed. */
function whileUnzoomed(command: string): string {
	return `if-shell -F "#{==:#{window_zoomed_flag},0}" "${command}"`;
}

function resizeCommand(paneId: string, width: number): string {
	return `resize-pane -t ${paneId} -x ${clampedWidth(width)}`;
}

/**
 * Layout hook body: resize the sidebar, then — when the layout left it off the
 * full-height left column (pane_height != window_height or pane_left != 0) —
 * detach and re-join it as the full-height left column. `-d` on join-pane keeps
 * the currently active pane active, so the sidebar never steals focus.
 */
function layoutHookCommand(windowId: string, paneId: string, width: number): string {
	const columns = clampedWidth(width);
	const stacked = "#{||:#{!=:#{pane_height},#{window_height}},#{!=:#{pane_left},0}}";
	const reopen = [
		`break-pane -d -s ${paneId} -n pi-sidebar`,
		`join-pane -hbfd -l ${columns} -s ${paneId} -t ${windowId}`,
	].join(" ; ");
	return whileUnzoomed(
		`${resizeCommand(paneId, width)} ; if-shell -F -t ${paneId} '${stacked}' '${reopen}'`,
	);
}

function hookArgs(
	hook: string,
	windowId: string,
	command: string,
): string[] {
	return ["set-hook", "-w", "-t", windowId, hook, command];
}

/** tmux argv that installs the fixed-width resize hook for one sidebar pane. */
export function sidebarResizeHookArgs(
	windowId: string,
	paneId: string,
	width: number,
): string[] {
	return hookArgs(
		SIDEBAR_RESIZE_HOOK,
		windowId,
		whileUnzoomed(resizeCommand(paneId, width)),
	);
}

/** tmux argv that installs the layout-change hook for one sidebar pane. */
export function sidebarLayoutHookArgs(
	windowId: string,
	paneId: string,
	width: number,
): string[] {
	return hookArgs(
		SIDEBAR_LAYOUT_HOOK,
		windowId,
		layoutHookCommand(windowId, paneId, width),
	);
}

/** tmux argv that excludes the sidebar from `synchronize-panes` windows. */
export function sidebarSyncOffArgs(paneId: string): string[] {
	return ["set-option", "-p", "-t", paneId, SIDEBAR_SYNC_OPTION, "off"];
}

/** Guard marker value: version plus configured width, e.g. `3:34`. */
export function sidebarGuardValue(width: number): string {
	return `${SIDEBAR_GUARD_VERSION}:${clampedWidth(width)}`;
}

/** tmux argv that records the applied guard version and width on the pane. */
export function sidebarGuardOptionArgs(paneId: string, width: number): string[] {
	return [
		"set-option",
		"-p",
		"-t",
		paneId,
		SIDEBAR_GUARD_OPTION,
		sidebarGuardValue(width),
	];
}

/**
 * All tmux argvs that guard one sidebar pane: out of synchronize-panes, both
 * width/layout hooks, and the guard marker.
 */
export function sidebarGuardCommands(
	windowId: string,
	paneId: string,
	width: number,
): string[][] {
	return [
		sidebarSyncOffArgs(paneId),
		sidebarResizeHookArgs(windowId, paneId, width),
		sidebarLayoutHookArgs(windowId, paneId, width),
		sidebarGuardOptionArgs(paneId, width),
	];
}
