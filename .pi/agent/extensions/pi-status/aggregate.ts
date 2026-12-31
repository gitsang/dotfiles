export type State = "idle" | "gen" | "done";

/**
 * Everything the piState module can display: the three primary states plus the
 * derived `waiting` (main session is not generating, but this session still has
 * an in-flight subagent). `waiting` is NEVER a `State`: the store record keeps
 * `state` in the idle|gen|done vocabulary so older readers keep working, and
 * carries the derived value in the optional `renderState` field.
 */
export type RenderState = State | "waiting";

/**
 * Display/aggregation rank of a rendered state (lower = more urgent): a real
 * turn (`gen`) always outranks waiting, which outranks a finished or idle
 * session. Shared by the pi-panel sidebar, the pi-web facet and the tree model
 * so every surface orders and counts cards the same way.
 */
export const RENDER_STATE_PRIORITY: Record<RenderState, number> = {
	gen: 0,
	waiting: 1,
	done: 2,
	idle: 3,
};

/**
 * Writer side of the one state rule: what a publisher puts into its record's
 * `renderState`, derived from the two inputs it already holds — the main
 * session `state` and whether THIS session still has in-flight subagent work.
 * A real turn (`gen`) always wins, otherwise busy subagent work shows
 * `waiting`, otherwise the main state is drawn as-is.
 *
 * `effectiveRecordState()` is the reader side of the exact same rule: for every
 * (state, subagentBusy) pair,
 * `effectiveRecordState({ state, renderState: deriveRenderState(state, busy) })`
 * equals `deriveRenderState(state, busy)`. Both live here so the writer and all
 * readers (tmux sidebar, pi-web facet/tree, card viewers) cannot drift apart.
 */
export function deriveRenderState(state: State, subagentBusy: boolean): RenderState {
	if (state === "gen") return "gen";
	if (subagentBusy) return "waiting";
	return state;
}

/**
 * The state a record should be DRAWN as, derived from its two fields:
 * a primary `gen` always wins (defensive: a stale `renderState` can never hide
 * a real turn), otherwise a `renderState` of `waiting` shows waiting, and
 * everything else falls back to the primary state. Records written before
 * `renderState` existed (or by an older writer) render exactly as `state`.
 */
export function effectiveRecordState(record: {
	state: State;
	renderState?: RenderState;
}): RenderState {
	if (record.state === "gen") return "gen";
	return record.renderState === "waiting" ? "waiting" : record.state;
}

export interface MarkerGlyphs {
	idle: string;
	busy: string;
	done: string;
}

export interface StateCounts {
	idle: number;
	gen: number;
	done: number;
}

const SUPERSCRIPT_DIGITS = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"] as const;

export function countStates(states: readonly State[]): StateCounts {
	const counts: StateCounts = { idle: 0, gen: 0, done: 0 };
	for (const state of states) counts[state] += 1;
	return counts;
}

export function superscriptCount(count: number): string {
	return String(Math.max(0, Math.trunc(count)))
		.replace(/\d/g, (digit) => SUPERSCRIPT_DIGITS[Number(digit)]);
}

/** Idle is implicit unless every registered Pi process is idle. */
export function formatAggregateMarker(
	states: readonly State[],
	glyphs: MarkerGlyphs,
): string | null {
	if (states.length === 0) return null;
	const counts = countStates(states);
	if (counts.gen === 0 && counts.done === 0) return glyphs.idle;

	let marker = "";
	if (counts.gen > 0) marker += `${glyphs.busy} ${superscriptCount(counts.gen)}`;
	if (counts.done > 0) marker += `${glyphs.done} ${superscriptCount(counts.done)}`;
	return marker;
}
