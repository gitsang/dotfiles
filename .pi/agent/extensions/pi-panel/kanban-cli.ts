/**
 * kanban-cli — the standalone kanban CLI: the tmux-popup TUI (`kanban-popup.ts`
 * opens `<node> kanban-cli.ts tui --store <dir> [--project <id>]`), a plain
 * text `board` for scripts / non-TTY use, and a local `rebuild` repair.
 *
 *   tui      --store DIR [--project ID | --all] [--actor REF]   interactive TUI
 *   board    --store DIR [--project ID | --all] [--limit N] [--closed]  plain-text board
 *   lists    --store DIR [--project ID | --all]                 the board's lists + List Options
 *   migrate  --store DIR [--project ID | --all] [--dry-run]     the board-list migration
 *   rebuild  --store DIR [--project ID | --all]                 rebuildDerived
 *
 * The view is chosen explicitly: `--project` (must be registered) or `--all`;
 * with neither, the only registered project is used when there is exactly one,
 * otherwise the global board over every project. A cwd never selects a project.
 *
 * The TUI is deliberately a *simple* surface: read the board, and label /
 * claim / release / comment / close (= archive) / delete. Everything long-form
 * (titles, descriptions, labels, dates, links) stays in the web panel or
 * `/pi-panel:kanban new`.
 *
 * The TUI renders the board lists (Open, the board's label lists, and Closed)
 * and labels onto them: a board list is one plain label, so putting a card on a
 * label list adds that label and takes the source column's label off (a scoped
 * label replaces the item's label of the same scope) and reopens a closed card;
 * the Closed/Open lists close/reopen (`archive`). `C` shows the Closed list for
 * this session only — the project's
 * `Show Closed list` List Option is not touched (that is `lists`,
 * `/kanban option show-closed on` or the web board's List Options menu).
 *
 * This module owns everything the pure `kanban-tui.ts` may not touch: raw mode
 * + the alternate screen (restored on every exit path), SIGINT/SIGTERM/SIGWINCH
 * handling, `watchBoard` reloads, the store writes (with `expectedRev` and
 * one-line conflict recovery) and the row-diff repaint throttle. It imports
 * no pi host module, so `node kanban-cli.ts` runs outside pi (the popup does).
 */
import { findProject, listProjects } from "./kanban/projects.ts";
import { resolveKanbanDir } from "./kanban/io.ts";
import {
	BOARD_MIGRATION_VERSION,
	migrateAllBoards,
	migrateBoard,
	type MigrationReport,
} from "./kanban/migrate.ts";
import {
	UNKNOWN_COLUMN_ID,
	agentActor,
	defaultBoardConfig,
	humanActor,
	listForId,
	nonNegativeInt,
	normalizeBoardConfig,
	visibleLists,
	type KanbanActor,
} from "./kanban/model.ts";
import { pathToFileURL } from "node:url";
import { boardView, itemView } from "./kanban/query.ts";
import {
	addComment,
	archiveItem,
	claimItem,
	deleteItem,
	getItem,
	rebuildDerived,
	releaseItem,
	updateItem,
	type ItemPatch,
} from "./kanban/store.ts";
import { WATCH_DEBOUNCE_MS, watchBoard, watchBoardProject, type BoardWatcher } from "./kanban/watch.ts";
import {
	TUI_ESC_FLUSH_MS,
	TUI_RELOAD_MIN_GAP_MS,
	clampTuiState,
	columnLabelPlan,
	decodeKeys,
	detailFromItemView,
	initialTuiState,
	labelColumnPlan,
	paintTuiFrame,
	reduceKey,
	renderBoardText,
	renderFrame,
	tuiBoardFromView,
	withDetail,
	type TuiBoard,
	type TuiCard,
	type TuiColumn,
	type TuiContext,
	type TuiDetail,
	type TuiEffect,
	type TuiKey,
	type TuiLabelPlan,
	type TuiProjectRef,
	type TuiState,
} from "./kanban-tui.ts";

export const KANBAN_CLI_USAGE = `usage: kanban-cli.ts <command> [options]

  tui      [--store DIR] [--project ID | --all] [--actor REF]
           interactive board (tmux popup); needs a TTY
  board    [--store DIR] [--project ID | --all] [--limit N] [--closed]
           print the board as plain text (lists: Open, the board's label lists, Closed)
  lists    [--store DIR] [--project ID | --all]
           print the board's lists with counts and the List Options
  migrate  [--store DIR] [--project ID | --all] [--dry-run]
           add the seed labels and the board config, fold a legacy status field
           into its label and strip it (idempotent, backs up)
  rebuild  [--store DIR] [--project ID | --all]
           rebuild derived fields (participants, comment counts)

  --store DIR   kanban root (default ~/.pi/agent/kanban, or PI_KANBAN_DIR)
  --project ID  one board; omitted = the only project, else all projects
  --all         every registered project in one global board
  --closed      board: also list closed (archived) items inline in the label lists
  --dry-run     migrate: report what would change without writing anything
  --actor REF   actor for writes ("agent:<callsign>", "human:<user>");
                default PI_TELECOM_CALLSIGN, else human:$USER

  TUI keys: m label  a claim  u release  c comment  x close/reopen  X delete (y confirms)
            C show closed list (local)  ⏎ detail  p project  / filter  ? help  q quit
`;

export const EXIT_USAGE = 2;

export type KanbanCliCommand = "tui" | "board" | "lists" | "migrate" | "rebuild" | "help";

export interface KanbanCliArgs {
	command: KanbanCliCommand;
	store?: string;
	project?: string;
	all: boolean;
	/** `--closed`: `board` also lists closed (archived) items */
	closed: boolean;
	/** `--dry-run`: `migrate` reports what would change without writing */
	dryRun: boolean;
	limit?: number;
	actor?: string;
	/** set when the argv was unusable (main prints usage and exits EXIT_USAGE) */
	error?: string;
}

/** Parse argv. Pure: no env, no fs — the caller resolves the store default. */
export function parseKanbanCliArgs(argv: readonly string[]): KanbanCliArgs {
	const args: KanbanCliArgs = { command: "help", all: false, closed: false, dryRun: false };
	const words: string[] = [];
	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index] ?? "";
		const takeValue = (flag: string): string | undefined | null => {
			const next = argv[index + 1];
			if (next !== undefined && !next.startsWith("-")) {
				index += 1;
				return next;
			}
			args.error = `${flag} needs a value`;
			return null;
		};
		if (token === "--all") {
			args.all = true;
			continue;
		}
		if (token === "--closed") {
			args.closed = true;
			continue;
		}
		if (token === "--dry-run") {
			args.dryRun = true;
			continue;
		}
		if (token === "--store" || token === "-s") {
			const value = takeValue(token);
			if (value === null) return args;
			if (value !== undefined) args.store = value;
			continue;
		}
		if (token.startsWith("--store=")) {
			const value = token.slice("--store=".length);
			if (value.length > 0) args.store = value;
			continue;
		}
		if (token === "--project" || token === "-p") {
			const value = takeValue(token);
			if (value === null) return args;
			if (value !== undefined) args.project = value;
			continue;
		}
		if (token.startsWith("--project=")) {
			const value = token.slice("--project=".length);
			if (value.length > 0) args.project = value;
			continue;
		}
		if (token === "--actor") {
			const value = takeValue(token);
			if (value === null) return args;
			if (value !== undefined) args.actor = value;
			continue;
		}
		if (token.startsWith("--actor=")) {
			const value = token.slice("--actor=".length);
			if (value.length > 0) args.actor = value;
			continue;
		}
		if (token === "--limit") {
			const value = takeValue(token);
			if (value === null) return args;
			if (value !== undefined && /^\d+$/.test(value)) args.limit = Number.parseInt(value, 10);
			continue;
		}
		if (token.startsWith("--limit=")) {
			const value = token.slice("--limit=".length);
			if (/^\d+$/.test(value)) args.limit = Number.parseInt(value, 10);
			continue;
		}
		if (token === "--help" || token === "-h") {
			args.command = "help";
			return args;
		}
		if (token.startsWith("-")) {
			args.error = `unknown option: ${token}`;
			return args;
		}
		words.push(token);
	}
	const command = words[0];
	if (command === undefined) {
		args.command = "help";
		return args;
	}
	if (
		command === "tui" ||
		command === "board" ||
		command === "lists" ||
		command === "migrate" ||
		command === "rebuild" ||
		command === "help"
	) {
		args.command = command;
		return args;
	}
	args.error = `unknown command: ${command}`;
	return args;
}

/**
 * The actor writes are attributed to: an explicit `--actor`, else
 * `PI_TELECOM_CALLSIGN` (agent), else the human behind `$USER`. The popup has
 * no pi session, so this is the only identity available there.
 */
export function cliActor(explicit?: string, env: NodeJS.ProcessEnv = process.env): KanbanActor {
	if (explicit !== undefined && explicit.trim().length > 0) {
		return agentActor({ explicit: explicit.trim() });
	}
	if (typeof env.PI_TELECOM_CALLSIGN === "string" && env.PI_TELECOM_CALLSIGN.trim().length > 0) {
		return agentActor({ callsign: env.PI_TELECOM_CALLSIGN });
	}
	return humanActor({ user: env.USER ?? null });
}

export interface CliView {
	all: boolean;
	project?: string;
}

export interface ResolveViewInput {
	store: string;
	project?: string;
	all: boolean;
}

export interface ResolveViewResult {
	view: CliView;
	/** human-readable note (shown in the TUI title/hint and on stderr for `board`) */
	note?: string;
	/** true when an explicit `--project` is not in the registry */
	unknownProject?: boolean;
}

/**
 * Which board the CLI opens: an explicit `--project` (must be registered) wins
 * over `--all` — the same precedence the tool, the RPC and the web panel use —
 * then `--all` (global), else the only registered project, else the global board
 * with a note. A cwd is never consulted — a kanban project is a logical project
 * a human created.
 */
/**
 * Which board the CLI opens: an explicit `--project` (must be registered) wins
 * over `--all` — the same precedence the tool, the RPC and the web panel use —
 * then `--all` (global), else the only registered project, else the global board
 * with a note. A cwd is never consulted — a kanban project is a logical project
 * a human created.
 */
export function resolveCliView(input: ResolveViewInput): ResolveViewResult {
	const projects = listProjects(input.store);
	const explicit = input.project?.trim();
	if (explicit !== undefined && explicit.length > 0) {
		if (!projects.some((project) => project.id === explicit)) {
			return {
				view: { all: false, project: explicit },
				note: `unknown kanban project "${explicit}"`,
				unknownProject: true,
			};
		}
		return { view: { all: false, project: explicit } };
	}
	if (input.all) return { view: { all: true } };	if (projects.length === 1) return { view: { all: false, project: projects[0].id } };
	if (projects.length === 0) {
		return { view: { all: true }, note: "No projects — create one: /pi-panel:kanban project new <name>" };
	}
	return { view: { all: true }, note: "no project selected — showing all projects" };
}

// ---------------------------------------------------------------------------
// Effect → store
// ---------------------------------------------------------------------------

export interface EffectOutcome {
	ok: boolean;
	message: string;
	/** true when the board should be re-read after this effect */
	reload: boolean;
}

/** The one-line message of an `update` effect: close/reopen, the label list and/or a reorder. */
function updateEffectMessage(effect: Extract<TuiEffect, { type: "update" }>): string {
	const number = effect.number;
	const parts: string[] = [];
	if (effect.archived === true) parts.push(`closed #${number} (C shows closed items)`);
	else if (effect.archived === false) parts.push(`reopened #${number}`);
	if (effect.labels !== undefined) {
		parts.push(
			effect.labels.length > 0
				? `#${number} labels: ${effect.labels.join(", ")}`
				: `#${number} labels cleared`,
		);
	}
	if (effect.order !== undefined) parts.push(`#${number} reordered`);
	return parts.length > 0 ? parts.join("; ") : `updated #${number}`;
}

/** Run one reducer effect against the store (exported so tests can drive it). */
export function applyTuiEffect(root: string, effect: TuiEffect, actor: KanbanActor): EffectOutcome {
	// An explicit expectedRev that is not a non-negative integer must never slip
	// through to the store as "no guard": refuse it readably before any write.
	if ("expectedRev" in effect && nonNegativeInt(effect.expectedRev) === undefined) {
		return { ok: false, message: "invalid: expectedRev must be a non-negative integer", reload: false };
	}
	switch (effect.type) {
		case "update": {
			const patch: ItemPatch = {};
			if (effect.labels !== undefined) patch.labels = effect.labels;
			if (effect.order !== undefined) patch.order = effect.order;
			if (effect.archived !== undefined) patch.archived = effect.archived;
			const result = updateItem(root, effect.project, effect.number, patch, {
				actor: actor.id,
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(result, updateEffectMessage(effect));
		}
		case "claim": {
			const result = claimItem(root, effect.project, effect.number, {
				actor: actor.id,
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(result, `claimed #${effect.number}`);
		}
		case "release": {
			const result = releaseItem(root, effect.project, effect.number, {
				actor: actor.id,
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(result, `released #${effect.number}`);
		}
		case "comment": {
			const result = addComment(root, effect.project, effect.number, effect.body, {
				actor: actor.id,
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(result, `commented on #${effect.number}`);
		}
		case "archive": {
			const result = archiveItem(root, effect.project, effect.number, {
				archived: effect.archived,
				actor: actor.id,
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(
				result,
				effect.archived ? `closed #${effect.number} (C shows closed items)` : `reopened #${effect.number}`,
			);
		}
		case "delete": {
			const result = deleteItem(root, effect.project, effect.number, {
				actor: actor.id,
				...(effect.force === true ? { force: true } : {}),
				expectedRev: effect.expectedRev,
			});
			return writeOutcome(result, `deleted #${effect.number}`);
		}
		default:
			return { ok: true, message: "", reload: false };
	}
}

function writeOutcome(
	result: { ok: true; note?: string } | { ok: false; error: { code: string; message: string } },
	successMessage: string,
): EffectOutcome {
	if (result.ok) {
		// the store explains a side effect — keep it on the same one-line message
		const note = typeof result.note === "string" && result.note.length > 0 ? ` — ${result.note}` : "";
		return { ok: true, message: `${successMessage}${note}`, reload: true };
	}
	const error = result.error;
	if (error.code === "conflict") {
		return { ok: false, message: `conflict: ${error.message} — reloaded`, reload: true };
	}
	return { ok: false, message: `${error.code}: ${error.message}`, reload: false };
}

// ---------------------------------------------------------------------------
// TUI runtime
// ---------------------------------------------------------------------------

/** The pieces of a terminal stream the TUI touches (stdin/stderr stay untouched). */
export interface TuiIo {
	write?(chunk: string): unknown;
	on?(event: string, listener: (...args: unknown[]) => void): unknown;
	off?(event: string, listener: (...args: unknown[]) => void): unknown;
	setRawMode?(mode: boolean): unknown;
	pause?(): unknown;
	isTTY?: boolean;
	columns?: number;
	rows?: number;
}

export interface TuiStreams {
	input: TuiIo;
	output: TuiIo;
}

export interface RunTuiOptions {
	root: string;
	project?: string;
	all: boolean;
	actor: KanbanActor;
	streams?: TuiStreams;
	color?: boolean;
	/** test hook: called after the first frame is painted */
	onFirstFrame?: () => void;
}

const ENTER_FULLSCREEN = "\x1b[?1049h\x1b[?25l\x1b[H";
const LEAVE_FULLSCREEN = "\x1b[0m\x1b[?25h\x1b[?1049l";

function readSize(stream: TuiStreams): { width: number; height: number } {
	const width = typeof stream.output.columns === "number" && stream.output.columns > 0 ? stream.output.columns : 80;
	const height = typeof stream.output.rows === "number" && stream.output.rows > 0 ? stream.output.rows : 24;
	return { width, height };
}

function writeTo(stream: TuiIo, chunk: string): void {
	stream.write?.(chunk);
}

/**
 * What a global-view label writes: the target is the card's OWN project's list for
 * the group (`listForId` on that project's board config — `closed` → close,
 * `open` → reopen, a label list → its label, added and the source column's taken
 * off). A project whose board has no such list cannot receive the card, so the
 * write is refused.
 */
function globalTargetEffect(
	root: string,
): (card: TuiCard, column: TuiColumn, from?: TuiColumn) => TuiLabelPlan | undefined {
	return (card, column, from) => {
		if (column.id === UNKNOWN_COLUMN_ID) return undefined;
		const config = normalizeBoardConfig(findProject(root, card.project)?.board, defaultBoardConfig());
		const list = listForId(config, column.id);
		if (!list) return undefined;
		if (list.kind === "closed") return { archived: true };
		if (list.kind === "open") return { archived: false };
		return labelColumnPlan(card, list.label ?? "", from);
	};
}

function loadDetail(root: string, project: string, number: number): TuiDetail | null {
	const view = itemView(project, number, { dir: root, comments: 20, events: 10 });
	if (!view) return null;
	const detail = detailFromItemView(view);
	if (view.item.parent !== undefined) {
		const parent = getItem(root, project, view.item.parent);
		if (parent) detail.parentTitle = parent.title;
	}
	return detail;
}

/**
 * Run the interactive TUI until the user quits (q / Ctrl-C / SIGINT / SIGTERM).
 * Never leaves the terminal in raw mode or on the alternate screen.
 */
export async function runKanbanTui(options: RunTuiOptions): Promise<number> {
	const streams = options.streams ?? { input: process.stdin, output: process.stdout };
	const { input, output } = streams;
	if (input.isTTY !== true || output.isTTY !== true) {
		writeTo(output, "kanban: the TUI needs an interactive terminal (use `kanban-cli.ts board` instead)\n");
		return EXIT_USAGE;
	}
	const root = resolveKanbanDir(options.root);
	const resolved = resolveCliView({
		store: root,
		...(options.project !== undefined ? { project: options.project } : {}),
		all: options.all,
	});
	if (options.project !== undefined && options.project.trim().length > 0 && resolved.unknownProject === true) {
		writeTo(output, `kanban: ${resolved.note ?? "unknown project"}\n`);
		return EXIT_USAGE;
	}
	let view: CliView = resolved.view;

	let size = readSize(streams);
	let state: TuiState = initialTuiState({ status: resolved.note ?? "live" });
	const ctx: TuiContext = {
		board: { all: view.all, columns: [], broken: 0, ...(view.project !== undefined ? { project: view.project } : {}) },
		projects: [],
		actorId: options.actor.id,
		width: size.width,
		height: size.height,
		...(view.all
			? { targetEffect: globalTargetEffect(root) }
			: {
					targetEffect: (card: TuiCard, column: TuiColumn, from?: TuiColumn) =>
						columnLabelPlan(card, from, column),
				}),
	};
	let lastLines: string[] = [];
	let stopped = false;
	let lastReloadAt = 0;
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let escTimer: ReturnType<typeof setTimeout> | null = null;
	let keyBuffer = "";
	const watchers: BoardWatcher[] = [];
	let resolveExit: ((code: number) => void) | null = null;
	const done = new Promise<number>((resolve) => {
		resolveExit = resolve;
	});
	const stop = (code: number): void => {
		if (stopped) return;
		stopped = true;
		resolveExit?.(code);
	};

	const projectRefs = (): TuiProjectRef[] =>
		listProjects(root).map((project) => ({ id: project.id, name: project.name }));

	const draw = (): void => {
		if (stopped) return;
		const lines = renderFrame(state, { ...ctx, ...(options.color === true ? { color: true } : {}) });
		const bytes = paintTuiFrame(lastLines, lines, ctx.height);
		if (bytes.length > 0) {
			lastLines = lines;
			writeTo(output, bytes);
		}
	};
	let drawPending = false;
	const scheduleDraw = (): void => {
		if (stopped || drawPending) return;
		drawPending = true;
		queueMicrotask(() => {
			drawPending = false;
			if (!stopped) draw();
		});
	};

	const reloadBoard = (reason: "initial" | "watch" | "manual" | "write" | "view"): void => {
		if (stopped) return;
		lastReloadAt = Date.now();
		// `C` is a local override: it renders (or hides) the Closed list for this
		// session only — the project's `Show Closed list` List Option is untouched
		const showClosedList = state.showClosedList;
		const view2 = boardView(
			view.all
				? { dir: root, all: true, showClosedList }
				: { dir: root, project: view.project as string, showClosedList },
		);
		ctx.board = tuiBoardFromView(view2);
		ctx.projects = projectRefs();
		ctx.targetEffect = view.all
			? globalTargetEffect(root)
			: (card: TuiCard, column: TuiColumn, from?: TuiColumn) => columnLabelPlan(card, from, column);
		if (reason === "manual") state = { ...state, status: "reloaded", message: "" };
		if (state.mode === "detail" && state.detail !== undefined) {
			const detail = loadDetail(root, state.detail.item.project, state.detail.item.number);
			if (detail === null) {
				state = { ...withDetail(state, null), mode: "normal", message: "item disappeared" };
			} else {
				state = { ...state, detail, detailScroll: state.detailScroll };
			}
		}
		state = clampTuiState(state, ctx);
		scheduleDraw();
	};
	const scheduleReload = (reason: "watch" | "manual" | "write"): void => {
		if (stopped) return;
		const gap = Date.now() - lastReloadAt;
		if (gap >= TUI_RELOAD_MIN_GAP_MS) {
			reloadBoard(reason);
			return;
		}
		if (reloadTimer !== null) return;
		reloadTimer = setTimeout(() => {
			reloadTimer = null;
			scheduleReload(reason);
		}, TUI_RELOAD_MIN_GAP_MS - gap);
	};

	const closeWatchers = (): void => {
		for (const watcher of watchers) watcher.close();
		watchers.length = 0;
	};
	const armWatchers = (): void => {
		closeWatchers();
		const onChange = (): void => scheduleReload("watch");
		watchers.push(watchBoard(root, onChange, { debounceMs: WATCH_DEBOUNCE_MS }));
		if (view.all) {
			for (const project of listProjects(root)) {
				watchers.push(watchBoardProject(root, project.id, onChange, { debounceMs: WATCH_DEBOUNCE_MS }));
			}
		} else if (view.project !== undefined) {
			watchers.push(watchBoardProject(root, view.project, onChange, { debounceMs: WATCH_DEBOUNCE_MS }));
		}
	};

	const setView = (next: CliView): void => {
		if (next.all === view.all && next.project === view.project) return;
		view = next;
		ctx.board = { all: view.all, columns: [], broken: 0, ...(view.project !== undefined ? { project: view.project } : {}) };
		state = { ...state, selected: [], focusCol: 0, labelTarget: 0, status: view.all ? "global view" : `project ${view.project}` };
		armWatchers();
		lastReloadAt = 0;
		reloadBoard("view");
	};

	const runEffects = (effects: readonly TuiEffect[]): void => {
		for (const effect of effects) {
			if (stopped) return;
			switch (effect.type) {
				case "quit":
					stop(0);
					return;
				case "reload":
					scheduleReload("manual");
					break;
				case "view":
					setView(effect.all ? { all: true } : { all: false, project: effect.project });
					break;
				case "open-detail": {
					const detail = loadDetail(root, effect.project, effect.number);
					if (detail === null) {
						state = { ...state, mode: "normal", message: `#${effect.number} not found` };
					} else {
						state = withDetail({ ...state, mode: "detail" }, detail);
					}
					break;
				}
				default: {
					const outcome = applyTuiEffect(root, effect, options.actor);
					state = { ...state, message: outcome.message };
					// a closed or deleted card must not stay open in the detail overlay
					if (outcome.ok && (effect.type === "archive" || effect.type === "delete")) {
						const hidden = effect.type === "delete" || effect.archived === true;
						const detail = state.detail;
						if (
							hidden &&
							detail !== undefined &&
							detail.item.project === effect.project &&
							detail.item.number === effect.number
						) {
							state = { ...withDetail(state, null), mode: "normal" };
						}
					}
					if (outcome.reload) scheduleReload("write");
					break;
				}
			}
		}
	};

	const handleKeys = (keys: readonly TuiKey[]): void => {
		for (const key of keys) {
			if (stopped) return;
			const reduction = reduceKey(state, key, ctx);
			state = clampTuiState(reduction.state, ctx);
			runEffects(reduction.effects);
			scheduleDraw();
		}
	};

	const onData = (chunk: unknown): void => {
		const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
		const decoded = decodeKeys(keyBuffer, text, { flush: false });
		keyBuffer = decoded.rest;
		if (escTimer !== null) {
			clearTimeout(escTimer);
			escTimer = null;
		}
		handleKeys(decoded.keys);
		if (keyBuffer.length > 0 && !stopped) {
			escTimer = setTimeout(() => {
				escTimer = null;
				const flushed = decodeKeys(keyBuffer, "", { flush: true });
				keyBuffer = flushed.rest;
				handleKeys(flushed.keys);
			}, TUI_ESC_FLUSH_MS);
			escTimer.unref?.();
		}
	};
	const onResize = (): void => {
		if (stopped) return;
		size = readSize(streams);
		ctx.width = size.width;
		ctx.height = size.height;
		state = clampTuiState(state, ctx);
		lastLines = [];
		draw();
	};
	const onSignal = (): void => stop(0);

	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	let rawEnabled = false;
	try {
		writeTo(output, ENTER_FULLSCREEN);
		if (typeof input.setRawMode === "function") {
			try {
				input.setRawMode(true);
				rawEnabled = true;
			} catch {
				rawEnabled = false;
			}
		}
		input.on?.("data", onData);
		output.on?.("resize", onResize);
		reloadBoard("initial");
		armWatchers();
		draw();
		options.onFirstFrame?.();
		return await done;
	} finally {
		stopped = true;
		if (reloadTimer !== null) clearTimeout(reloadTimer);
		if (escTimer !== null) clearTimeout(escTimer);
		closeWatchers();
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		try {
			input.off?.("data", onData);
			output.off?.("resize", onResize);
			// a paused stdin no longer keeps the event loop alive: without this the
			// process lingers after `q` even though the screen was restored.
			input.pause?.();
		} catch {
			// best effort
		}
		if (rawEnabled) {
			try {
				input.setRawMode?.(false);
			} catch {
				// best effort
			}
		}
		try {
			writeTo(output, LEAVE_FULLSCREEN);
		} catch {
			// best effort
		}
	}
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export interface CliMainStreams {
	stdout: { write(chunk: string): unknown; columns?: number; rows?: number; isTTY?: boolean };
	stderr: { write(chunk: string): unknown };
	stdin: TuiIo;
	env: NodeJS.ProcessEnv;
}

function defaultStreams(): CliMainStreams {
	return {
		stdout: process.stdout,
		stderr: process.stderr,
		stdin: process.stdin,
		env: process.env,
	};
}

/**
 * The `lists` report: the board's lists (Open + label lists + Closed) with the
 * counts the board itself renders (an archived item is counted as `+N closed`
 * while the Closed list is hidden), the List Options and the total counted once
 * per `project#number`.
 */
export function listsText(root: string, view: CliView): string {
	const projects = listProjects(root);
	const configs = view.all
		? projects.map((project) => normalizeBoardConfig(project.board, defaultBoardConfig()))
		: [normalizeBoardConfig(findProject(root, view.project ?? "")?.board, defaultBoardConfig())];
	const visibleIds = new Set<string>();
	let showOpenList = false;
	let showClosedList = false;
	for (const config of configs) {
		showOpenList = showOpenList || config.showOpenList;
		showClosedList = showClosedList || config.showClosedList;
		for (const list of visibleLists(config)) visibleIds.add(list.id);
	}
	const target = view.all ? { dir: root, all: true } : { dir: root, project: view.project as string };
	// `full` lists every list with the board's own counts; `actual` is what the
	// board renders right now (its `closed` chips are the hidden archived items)
	const full = boardView({ ...target, showOpenList: true, showClosedList: true });
	const actual = boardView(target);
	const actualById = new Map(actual.columns.map((column) => [column.id, column] as const));
	const seen = new Set<string>();
	for (const column of full.columns) for (const item of column.items) seen.add(item.id);
	const open = full.columns.find((column) => column.kind === "open")?.items.length ?? 0;
	const closed = full.columns.find((column) => column.kind === "closed")?.items.length ?? 0;
	const label = view.all
		? "all projects"
		: (projects.find((project) => project.id === view.project)?.name ?? view.project ?? "board");
	const total = seen.size;
	const lines: string[] = [
		`kanban lists ${label}: ${total} item${total === 1 ? "" : "s"} (${open} open, ${closed} closed)`,
		`List Options: showOpenList=${showOpenList}  showClosedList=${showClosedList}`,
	];
	if (full.columns.length === 0) {
		// `full` keeps Open/Closed whatever the List Options say, so an empty column
		// list means nothing could be rendered at all: no registry entry to read, a
		// board configured without a single visible list (`lists: []` plus both
		// List Options off), or a global overview whose projects hold no item (it
		// drops empty groups). Only the first one is a registration problem.
		const registered = view.all
			? projects.length > 0
			: projects.some((project) => project.id === view.project);
		if (!registered) lines.push("  (no project registered — is the project registered?)");
		else if (visibleIds.size === 0) {
			lines.push("  (no visible lists — enable Show Open list / Show Closed list or add a label list)");
		} else lines.push("  (no items yet — the overview only lists groups that hold items)");
	}
	const nameWidth = Math.max(4, ...full.columns.map((column) => column.name.length));
	for (const column of full.columns) {
		const hidden = visibleIds.has(column.id)
			? ""
			: `  (hidden: ${column.kind === "open" ? "showOpenList" : "showClosedList"} is false)`;
		const chip = actualById.get(column.id)?.closed ?? 0;
		const more = chip > 0 ? `  (+${chip} closed)` : "";
		lines.push(
			`  ${column.name.padEnd(nameWidth)}  ${column.items.length} item${column.items.length === 1 ? "" : "s"}${more}${hidden}`,
		);
	}
	return lines.join("\n");
}

/** The `migrate` report: what the board-list migration changed (or would change). */
export function migrationText(report: MigrationReport): string {
	const lines: string[] = [
		`kanban migrate${report.dryRun ? " (dry run)" : ""}: ${report.projects.length} project${report.projects.length === 1 ? "" : "s"}, ${report.itemsChanged} item${report.itemsChanged === 1 ? "" : "s"} changed${report.skipped > 0 ? `, ${report.skipped} skipped` : ""}`,
	];
	if (report.backup !== null) lines.push(`backup: ${report.backup}`);
	for (const project of report.projects) {
		const bits: string[] = [];
		if (project.boardAdded) bits.push("board added");
		if (project.labelsAdded.length > 0) {
			bits.push(`+${project.labelsAdded.length} label${project.labelsAdded.length === 1 ? "" : "s"}`);
		}
		if (project.statusesStripped > 0) {
			bits.push(`${project.statusesStripped} legacy status field${project.statusesStripped === 1 ? "" : "s"} stripped`);
		}
		bits.push(`${project.itemsChanged} item${project.itemsChanged === 1 ? "" : "s"} changed`);
		if (project.skipped > 0) bits.push(`${project.skipped} skipped`);
		lines.push(`  ${project.project}: ${bits.join(", ")}`);
	}
	const untouched = report.projects.every(
		(project) =>
			project.itemsChanged === 0 &&
			project.statusesStripped === 0 &&
			!project.boardAdded &&
			project.labelsAdded.length === 0,
	);
	if (untouched && report.projects.length > 0) lines.push("  (already migrated — nothing was written)");
	return lines.join("\n");
}

export async function main(argv: readonly string[], streams: CliMainStreams = defaultStreams()): Promise<number> {
	const args = parseKanbanCliArgs(argv);
	if (args.error !== undefined) {
		streams.stderr.write(`kanban: ${args.error}\n\n${KANBAN_CLI_USAGE}`);
		return EXIT_USAGE;
	}
	if (args.command === "help") {
		streams.stdout.write(KANBAN_CLI_USAGE);
		return 0;
	}
	const root = resolveKanbanDir(args.store ?? streams.env.PI_KANBAN_DIR);
	const resolved = resolveCliView({
		store: root,
		...(args.project !== undefined ? { project: args.project } : {}),
		all: args.all,
	});

	if (args.command === "board") {
		if (resolved.unknownProject === true) {
			streams.stderr.write(`kanban: ${resolved.note ?? "unknown project"}\n`);
			return EXIT_USAGE;
		}
		const view = boardView(
			resolved.view.all
				? { dir: root, all: true, ...(args.closed ? { filter: { includeArchived: true } } : {}) }
				: {
						dir: root,
						project: resolved.view.project as string,
						...(args.closed ? { filter: { includeArchived: true } } : {}),
					},
		);
		const board: TuiBoard = tuiBoardFromView(view);
		const label = resolved.view.all ? "all projects" : (resolved.view.project ?? "board");
		const projects = listProjects(root).map((project) => ({ id: project.id, name: project.name }));
		const name = resolved.view.all
			? label
			: (projects.find((project) => project.id === resolved.view.project)?.name ?? label);
		streams.stdout.write(
			`${renderBoardText(board, { label: name, ...(args.limit !== undefined ? { limit: args.limit } : {}) })}\n`,
		);
		if (resolved.note !== undefined) streams.stderr.write(`kanban: ${resolved.note}\n`);
		return 0;
	}

	if (args.command === "lists") {
		if (resolved.unknownProject === true) {
			streams.stderr.write(`kanban: ${resolved.note ?? "unknown project"}\n`);
			return EXIT_USAGE;
		}
		streams.stdout.write(`${listsText(root, resolved.view)}\n`);
		if (resolved.note !== undefined) streams.stderr.write(`kanban: ${resolved.note}\n`);
		return 0;
	}

	if (args.command === "migrate") {
		if (resolved.unknownProject === true) {
			streams.stderr.write(`kanban: ${resolved.note ?? "unknown project"}\n`);
			return EXIT_USAGE;
		}
		const dryRun = args.dryRun;
		let report: MigrationReport;
		if (resolved.view.all) {
			const all = migrateAllBoards(root, { dryRun });
			if (!all.ok) {
				streams.stderr.write(`kanban: migrate: ${all.error.message}\n`);
				return 1;
			}
			report = all.report;
		} else {
			const single = migrateBoard(root, resolved.view.project as string, { dryRun });
			if (!single.ok) {
				streams.stderr.write(`kanban: migrate ${resolved.view.project}: ${single.error.message}\n`);
				return 1;
			}
			const entry = single.report;
			report = {
				version: BOARD_MIGRATION_VERSION,
				root,
				projects: [entry],
				itemsChanged: entry.itemsChanged,
				statusesStripped: entry.statusesStripped,
				skipped: entry.skipped,
				dryRun,
				backup: entry.backup,
			};
		}
		streams.stdout.write(`${migrationText(report)}\n`);
		return 0;
	}

	if (args.command === "rebuild") {
		const projects = listProjects(root);
		const targets = resolved.view.all
			? projects.map((project) => project.id)
			: [resolved.view.project ?? ""];
		if (targets.length === 0) {
			streams.stdout.write("kanban: no projects to rebuild\n");
			return 0;
		}
		for (const project of targets) {
			if (project.length === 0) continue;
			const result = rebuildDerived(root, project);
			if (!result.ok) {
				streams.stderr.write(`kanban: rebuild ${project}: ${result.error.message}\n`);
				return 1;
			}
			streams.stdout.write(`kanban: ${project} rebuilt (${result.repaired.length} item(s) repaired)\n`);
		}
		return 0;
	}

	return await runKanbanTui({
		root,
		...(args.project !== undefined ? { project: args.project } : {}),
		all: args.all,
		actor: cliActor(args.actor, streams.env),
		streams: { input: streams.stdin, output: streams.stdout },
		color: streams.env.NO_COLOR === undefined,
	});
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(error: unknown) => {
			const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
			process.stderr.write(`kanban: ${message}\n`);
			process.exitCode = 1;
		},
	);
}
