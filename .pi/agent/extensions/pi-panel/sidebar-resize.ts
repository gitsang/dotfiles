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
 *   because resizing would unzoom the window; the rebuild is latched by
 *   `@pi_sidebar_rebuild` (at most one attempt per layout change, never a loop)
 *   and shielded by `@pi_sidebar_moving` so `ensure-all` never mistakes the
 *   temporary gap for a missing sidebar and splits a second one;
 * - the layout hook ends with an auto-exit check: when the sidebar is the
 *   only pane left in its window (every agent pane closed), it kills its own
 *   pane so tmux destroys the window instead of leaving a sidebar-only one.
 *   `@pi_sidebar` (the lone pane is the active one, so the format resolves on
 *   it) keeps a stale hook from killing a lone non-sidebar pane, and
 *   `@pi_sidebar_moving` skips the rebuild's break-pane gap;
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
export const SIDEBAR_GUARD_VERSION = 5;
export const SIDEBAR_SYNC_OPTION = "synchronize-panes";
/** Window option set while the layout hook is relocating the sidebar pane. */
export const SIDEBAR_MOVING_OPTION = "@pi_sidebar_moving";
/** Window option latching a failed rebuild so the layout hook cannot loop. */
export const SIDEBAR_REBUILD_OPTION = "@pi_sidebar_rebuild";

function clampedWidth(width: number): number {
	return Math.max(1, Math.trunc(width));
}

/** Only run the hook command while no pane of the window is zoomed. */
function whileUnzoomed(command: string): string {
	return `if-shell -F "#{==:#{window_zoomed_flag},0}" "${command}"`;
}

/**
 * Exit condition for the sidebar pane: it is the only pane left in its window
 * and still the guarded sidebar (with no relocation in flight). A lone pane is
 * necessarily the active one, so the pane format `@pi_sidebar` resolves on it.
 */
function aloneCondition(): string {
	return (
		`#{&&:#{==:#{window_panes},1},` +
		`#{&&:#{==:#{@pi_sidebar},1},#{!=:#{${SIDEBAR_MOVING_OPTION}},1}}}`
	);
}

/** tmux command that closes the sidebar pane once it is alone in the window. */
function exitWhenAloneCommand(paneId: string): string {
	return `if-shell -F '${aloneCondition()}' 'kill-pane -t ${paneId}'`;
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
	const inWindow = `#{==:#{window_id},${windowId}}`;
	const inColumn = `#{&&:${inWindow},#{&&:#{==:#{pane_height},#{window_height}},#{==:#{pane_left},0}}}`;
	const stacked = `#{||:#{!=:#{pane_height},#{window_height}},#{!=:#{pane_left},0}}`;
	// Rebuild only when the pane is still in this window and no rebuild is
	// already latched: the layout change caused by join-pane re-enters this
	// hook, and a rebuild that does not restore the column must not loop.
	const shouldRebuild = `#{&&:${inWindow},#{&&:${stacked},#{!=:#{${SIDEBAR_REBUILD_OPTION}},1}}}`;
	const reopen = [
		`set-option -w -t ${windowId} ${SIDEBAR_REBUILD_OPTION} 1`,
		`set-option -w -t ${windowId} ${SIDEBAR_MOVING_OPTION} 1`,
		`break-pane -d -s ${paneId} -n pi-sidebar`,
		`join-pane -hbfd -l ${columns} -s ${paneId} -t ${windowId}`,
		`set-option -wu -t ${windowId} ${SIDEBAR_MOVING_OPTION}`,
	].join(" ; ");
	return [
		whileUnzoomed(
			[
				resizeCommand(paneId, width),
				// A restored column clears the latch so the next layout command can
				// rebuild again; the latch only survives a rebuild that did not stick.
				`if-shell -F -t ${paneId} '${inColumn}' 'set-option -wu -t ${windowId} ${SIDEBAR_REBUILD_OPTION}'`,
				`if-shell -F -t ${paneId} '${shouldRebuild}' '${reopen}'`,
			].join(" ; "),
		),
		// Runs after the resize/rebuild body and outside whileUnzoomed: a window
		// left with only the sidebar may still be flagged zoomed.
		exitWhenAloneCommand(paneId),
	].join(" ; ");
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

/** Guard marker value: version plus configured width, e.g. `4:34`. */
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
