/** Row-clearing tail for a painted row: reset attributes, erase to end of line. */
export const ROW_TAIL = "\x1b[0m\x1b[K";

/**
 * Diff-paint `lines` over the previous frame `prev` (empty array = nothing
 * painted yet). Returns the bytes to write, or "" when nothing changed.
 *
 * Why not clear+redraw: tmux turns ED(2) (`\x1b[2J`) into a scroll-up of the
 * visible screen, so the old `\x1b[H\x1b[2J` + frame pushed one full frame per
 * repaint into the pane's scrollback (1M-line history limit × 17 sidebars =
 * tmux server memory/CPU blowup). And repainting every row on every frame (even
 * with absolute positioning) makes tmux re-send the whole pane to the client and
 * bounce the terminal cursor between panes, which reads as flicker — so only
 * the rows whose text actually changed are written. At 10 Hz a spinner therefore
 * rewrites exactly one row.
 */
export function paintDiff(prev: readonly string[], lines: readonly string[]): string {
	const first = prev.length === 0 && lines.length > 0;
	let out = "";
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (!first && index < prev.length && prev[index] === line) continue;
		out += `\x1b[${index + 1};1H${line}${ROW_TAIL}`;
	}
	// Rows that disappeared (frame shrank) are cleared; the very first paint also
	// clears everything below the frame once.
	if (first) {
		if (lines.length > 0) out += `\x1b[${lines.length + 1};1H\x1b[J`;
	} else if (lines.length < prev.length) {
		for (let index = lines.length; index < prev.length; index += 1) {
			out += `\x1b[${index + 1};1H${ROW_TAIL}`;
		}
	}
	// `\x1b[H` (cursor home) only — never `\x1b[2J` (ED 2), which tmux turns into a
	// screen scroll-up that fills the pane scrollback on every repaint. It also
	// sits at the end of the chunk so a stream of frames can be split on it.
	return out.length > 0 ? `\x1b[H${out}` : "";
}
