/**
 * kanban-command — the human side of kanban: the subcommands behind
 * `/pi-panel:kanban` and its short alias `/kanban`.
 *
 *   open [project]          the kanban TUI in a tmux popup (board text when
 *                           there is no tmux or no TUI)
 *   board [project|--all] [--closed]  the board as a compact table (list counts + titles);
 *                           `--closed` also lists the closed (= archived) items inline
 *   lists [project|--all]   the board's lists (Open + label lists + Closed) with counts
 *                           and the List Options (showOpenList / showClosedList)
 *   new --project <id> <title…>  create an item (human actor, `$USER`; no label by default —
 *                           move it onto a state list to give it one)
 *   claim <id>              become an assignee
 *   release <id>            give the item up
 *   done <id>               move the item onto state::done (reopens a closed item)
 *   move <id> <state|list>  move the item onto a board list: a list id (state-doing, open,
 *                           closed), a label (state::doing, priority::high) or a short
 *                           label name (doing). Moving onto a state list takes a closed item
 *                           OUT of the Closed list (it reopens, and the notice says so);
 *                           `open` reopens and `closed` closes without touching the labels
 *   comment <id> <text…>    append a comment
 *   close <id>              close the item (the `archived` flag: it leaves the Open list
 *                           and the label lists, and lands in the Closed list)
 *   reopen <id>             reopen a closed item (back in the Open list)
 *   delete <id> [--force]   delete an item for good (a non-closed item needs --force)
 *   projects                list the registered projects (id, name, repos, lists, …)
 *   project new <name> [--id <id>] [--desc <text>] [--repo <url|path>]… [--path <dir>]…
 *   project update <id> [--name <n>] [--desc <text>] [--repo …]… [--path …]…
 *   project delete <id> [--force]   (a non-empty board needs --force and is moved to boards/.trash/)
 *   option <show-open|show-closed> <on|off> [--project <id>]
 *                           flip one of the project board's List Options
 *   migrate [--project <id>] [--dry-run]
 *                           bring the store to the board-list shape (state::* labels +
 *                           board config, a legacy `status` folded into its state::*
 *                           label and stripped); idempotent, `--dry-run` reports only
 *   sync                    local-only repair (no remote sync in v1)
 *
 * An item has only labels: its state is a `state::*` scoped label (`state::todo`/
 * `state::doing`/`state::idea`/`state::done`, mutually exclusive like any scoped label)
 * and there is no separate status field. The board renders lists: the Open
 * list, one list per label list in the project's board config, and the Closed
 * list — close is separate from the labels (`archived`/`closedAt`), so closing
 * keeps the labels and `state::done` never closes.
 *
 * A kanban project is a logical project a human maintains: there is no cwd →
 * project fallback, so `new` (and an item id given as a bare number) names its
 * project explicitly.
 *
 * Flags (`--project`/`-p`, `--all`, `--limit`, `--closed`, `--force`,
 * `--dry-run`) are read ONLY in the leading segment right after the
 * subcommand: the first non-flag word starts the free text (a title or comment
 * body keeps everything, `--all` included), and `--` ends the flag segment
 * explicitly (`new --project p -- a --all title`). The commands whose only
 * words are ids ALSO read a boolean flag trailing after them (`hasFlag`):
 * `delete <id> --force`, `board <project> --closed`, `migrate <project>
 * --dry-run` (after a `--` they are escaped text again). `option` also accepts
 * `--project` after its two words.
 *
 * `<id>` is `"<project>#<number>"` or a bare number (which needs `--project`).
 * Reads (`board`/`lists`/`projects`/`sync`/the `open` fallback) reuse the tool's
 * own renderers so the model and the human see the same text; every write uses
 * the human actor (`resolveActor({}, "human")` → `human:$USER`), never the
 * agent's callsign. Failures are readable notifications, never thrown at the UI.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveKanbanDir } from "./kanban/io.ts";
import {
	defaultBoardConfig,
	humanActor,
	itemKey,
	labelName,
	listForId,
	nonEmptyString,
	normalizeBoardConfig,
	stateLabel,
	type BoardList,
} from "./kanban/model.ts";
import { createProject, deleteProject, findProject, listProjects, updateProject } from "./kanban/projects.ts";
import {
	addComment,
	archiveItem,
	createItem,
	deleteItem,
	moveItemToList,
	claimItem,
	releaseItem,
	type MoveToListInput,
} from "./kanban/store.ts";
import { openKanbanPopup } from "./kanban-popup.ts";
import {
	executeKanbanTool,
	resolveItemTarget,
	resolveProjectRef,
	sessionKanbanConfig,
	type KanbanToolParams,
	type KanbanToolResult,
} from "./kanban-tool.ts";

/** The `/pi-panel:kanban` subcommands, in completion/usage order. */
export const KANBAN_SUBCOMMANDS = [
	"open",
	"board",
	"new",
	"claim",
	"release",
	"done",
	"close",
	"reopen",
	"delete",
	"move",
	"comment",
	"projects",
	"project",
	"sync",
	"lists",
	"option",
	"migrate",
] as const;
export type KanbanSubcommand = (typeof KANBAN_SUBCOMMANDS)[number];

function notice(ctx: ExtensionContext, message: string, level: "info" | "warning" = "info"): void {
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

function isTui(ctx: ExtensionContext): boolean {
	return ctx.hasUI === true && ctx.mode === "tui";
}

interface ParsedArgs {
	/** positional words of the free-text segment (split on whitespace) */
	words: string[];
	/** the free-text segment verbatim (original spacing, quotes and all) */
	text: string;
	project?: string;
	all: boolean;
	limit?: number;
	/** `--closed`: board also lists closed (archived) items */
	closed: boolean;
	/** `--force`: delete an item that is not closed yet */
	force: boolean;
	/** `--dry-run`: `migrate` reports what would change without writing */
	dryRun: boolean;
}

interface WordToken {
	value: string;
	start: number;
}

function wordTokens(input: string): WordToken[] {
	const tokens: WordToken[] = [];
	const pattern = /\S+/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(input)) !== null) {
		tokens.push({ value: match[0], start: match.index });
	}
	return tokens;
}

/**
 * Split the rest of the line: known flags are taken out of the leading segment
 * only. The first non-flag token (or `--`) starts the free text, which is kept
 * verbatim so a title/comment containing `--all` or `--project x` is never
 * mangled.
 */
function parseRest(rest: string): ParsedArgs {
	const trimmed = rest.trim();
	const tokens = wordTokens(trimmed);
	const parsed: ParsedArgs = { words: [], text: "", all: false, closed: false, force: false, dryRun: false };
	let index = 0;
	for (; index < tokens.length; index += 1) {
		const token = tokens[index].value;
		if (token === "--") {
			index += 1;
			break;
		}
		if (token === "--all") {
			parsed.all = true;
			continue;
		}
		if (token === "--closed") {
			parsed.closed = true;
			continue;
		}
		if (token === "--force") {
			parsed.force = true;
			continue;
		}
		if (token === "--dry-run") {
			parsed.dryRun = true;
			continue;
		}
		if (token === "--project" || token === "-p") {
			const next = tokens[index + 1];
			if (next !== undefined && !next.value.startsWith("-")) {
				parsed.project = next.value;
				index += 1;
			}
			continue;
		}
		if (token.startsWith("--project=")) {
			const value = token.slice("--project=".length);
			if (value.length > 0) parsed.project = value;
			continue;
		}
		if (token === "--limit") {
			const next = tokens[index + 1];
			if (next !== undefined && /^\d+$/.test(next.value)) {
				parsed.limit = Number.parseInt(next.value, 10);
				index += 1;
			}
			continue;
		}
		if (token.startsWith("--limit=")) {
			const value = token.slice("--limit=".length);
			if (/^\d+$/.test(value)) parsed.limit = Number.parseInt(value, 10);
			continue;
		}
		// an unknown flag or the first positional word ends the flag segment
		break;
	}
	if (index < tokens.length) {
		parsed.text = trimmed.slice(tokens[index].start);
		parsed.words = parsed.text.split(/\s+/);
	}
	return parsed;
}

function runTool(ctx: ExtensionContext, params: Partial<KanbanToolParams>): KanbanToolResult {
	return executeKanbanTool(ctx, params as KanbanToolParams);
}

/**
 * True when a boolean flag was given: parsed from the leading flag segment, or
 * trailing after the positional words (the commands whose positionals are only
 * item/project ids also accept `delete <id> --force`, `board demo --closed`,
 * `migrate demo --dry-run`). A `--` in the free text ends the scan, so
 * `delete <id> -- --force`, `board <project> -- --closed` and
 * `migrate <project> -- --dry-run` are escaped text, not flags.
 */
function hasFlag(args: ParsedArgs, flag: "--closed" | "--force" | "--dry-run"): boolean {
	if (flag === "--closed" && args.closed) return true;
	if (flag === "--force" && args.force) return true;
	if (flag === "--dry-run" && args.dryRun) return true;
	const escape = args.words.indexOf("--");
	const scanned = escape === -1 ? args.words : args.words.slice(0, escape);
	return scanned.includes(flag);
}

function notifyToolResult(ctx: ExtensionContext, result: KanbanToolResult): void {
	const text = result.content[0]?.text ?? "";
	notice(ctx, text, result.isError === true ? "warning" : "info");
}

/** The board table text for a project (also the `open` fallback). */
function boardTextFor(ctx: ExtensionContext, args: ParsedArgs): string {
	const params: Partial<KanbanToolParams> = { action: "board" };
	const project = args.project ?? args.words[0];
	if (project !== undefined) params.project = project;
	if (args.all) params.scope = "all";
	if (args.limit !== undefined) params.limit = args.limit;
	if (hasFlag(args, "--closed")) params.includeArchived = true;
	return runTool(ctx, params).content[0]?.text ?? "";
}

function openCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const projects = listProjects(root);
	const named = args.project ?? args.words[0];
	if (named !== undefined) {
		const resolved = resolveProjectRef({ dir: root, project: named });
		if (!resolved.ok) {
			notice(ctx, `kanban: ${resolved.error.message}`, "warning");
			return;
		}
	}
	// an explicit project wins; the only project is the default; several projects
	// open the global board (the CLI resolves the same rule for a bare `tui`)
	const target = named ?? (projects.length === 1 ? projects[0].id : undefined);
	const boardText = (): string =>
		boardTextFor(ctx, {
			words: [],
			text: "",
			all: false,
			closed: false,
			force: false,
			dryRun: false,
			...(target !== undefined ? { project: target } : {}),
		});
	if (!isTui(ctx)) {
		notice(
			ctx,
			`kanban: the board popup needs the TUI — open the board in the web UI, or run /pi-panel:kanban board\n${boardText()}`,
			"info",
		);
		return;
	}
	openKanbanPopup(ctx, {
		storeDir: root,
		...(target !== undefined ? { project: target } : {}),
		fallbackText: boardText,
	});
}

function boardCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	notifyToolResult(ctx, runTool(ctx, taskParams(args, { action: "board" })));
}

function taskParams(args: ParsedArgs, base: Partial<KanbanToolParams>): Partial<KanbanToolParams> {
	const params: Partial<KanbanToolParams> = { ...base };
	const project = args.project ?? args.words[0];
	if (project !== undefined && params.project === undefined) params.project = project;
	if (args.all && params.scope === undefined) params.scope = "all";
	if (args.limit !== undefined && params.limit === undefined) params.limit = args.limit;
	if (hasFlag(args, "--closed") && params.includeArchived === undefined) params.includeArchived = true;
	return params;
}

function newCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const title = args.text.trim();
	if (title.length === 0) {
		notice(
			ctx,
			"kanban: new needs a title — /pi-panel:kanban new --project <id> <title…>",
			"warning",
		);
		return;
	}
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const explicit = nonEmptyString(args.project);
	if (explicit === undefined) {
		const projects = listProjects(root);
		notice(
			ctx,
			projects.length > 0
				? `kanban: new needs --project <id> — projects: ${projects.map((project) => project.id).join(", ")}`
				: "kanban: new needs --project <id> — no projects yet: /pi-panel:kanban project new <name>",
			"warning",
		);
		return;
	}
	const resolved = resolveProjectRef({ dir: root, project: explicit });
	if (!resolved.ok) {
		notice(ctx, `kanban: ${resolved.error.message}`, "warning");
		return;
	}
	const created = createItem(root, resolved.project.id, { title }, { actor: humanActor() });
	if (!created.ok) {
		notice(ctx, `kanban: ${created.error.message}`, "warning");
		return;
	}
	const item = created.item;
	// a fresh item has no label: it shows up in the Open list until it is moved
	notice(ctx, `kanban: created ${itemKey(item.project, item.number)}: ${item.title}`, "info");
}

/** The item a `<id>` word names, resolved as the human actor. */
function targetOf(
	args: ParsedArgs,
	ctx: ExtensionContext,
): { root: string; project: string; number: number } | null {
	const resolved = resolveItemTarget(ctx, args.words[0], {
		project: args.project,
		actor: humanActor(),
	});
	if (!resolved.ok) {
		notice(ctx, `kanban: ${resolved.error.message}`, "warning");
		return null;
	}
	return {
		root: resolved.target.root,
		project: resolved.target.project,
		number: resolved.target.number,
	};
}

function claimCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const claimed = claimItem(target.root, target.project, target.number, { actor: humanActor() });
	if (!claimed.ok) {
		notice(ctx, `kanban: ${claimed.error.message}`, "warning");
		return;
	}
	const item = claimed.item;
	notice(
		ctx,
		`kanban: ${itemKey(item.project, item.number)} assignees: ${item.assignees.join(", ") || "nobody"}`,
		"info",
	);
}

function releaseCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const released = releaseItem(target.root, target.project, target.number, { actor: humanActor() });
	if (!released.ok) {
		notice(ctx, `kanban: ${released.error.message}`, "warning");
		return;
	}
	const item = released.item;
	notice(
		ctx,
		`kanban: ${itemKey(item.project, item.number)} assignees: ${item.assignees.join(", ") || "nobody"}`,
		"info",
	);
}

/** The board config of a project, as the command side sees it. */
function boardConfigFor(root: string, project: string) {
	return normalizeBoardConfig(findProject(root, project)?.board, defaultBoardConfig());
}

/** Every list id a `move` may name (Open, the label lists, Closed), for the warning. */
function listIdsFor(root: string, project: string): string {
	return ["open", ...boardConfigFor(root, project).lists.map((list) => list.id), "closed"].join(", ");
}

/** The one-word destination of a move: a label list's short name, else the list id. */
function destinationOf(list: BoardList): string {
	if (list.kind === "label") {
		const name = labelName(list.label ?? "");
		if (name.length > 0) return name;
	}
	return list.id;
}

/** Move one item onto a board list (a state::* list, another label list, Open or Closed). */
function moveToList(
	ctx: ExtensionContext,
	target: { root: string; project: string; number: number },
	list: BoardList,
): void {
	const input: MoveToListInput = {};
	if (list.kind === "closed") input.archived = true;
	else if (list.kind === "open") input.archived = false;
	else if (list.label !== undefined) input.label = list.label;
	const moved = moveItemToList(target.root, target.project, target.number, input, { actor: humanActor() });
	if (!moved.ok) {
		notice(ctx, `kanban: ${moved.error.message}`, "warning");
		return;
	}
	const item = moved.item;
	const note = moved.note !== undefined ? ` — ${moved.note}` : "";
	notice(ctx, `kanban: ${itemKey(item.project, item.number)} → ${destinationOf(list)}${note}`, "info");
}

/**
 * `move <id> <state|list>`: a list id (`state-doing`, `open`, `closed`), a label
 * (`state::doing`, `priority::high`) or a short label name (`doing`).
 */
function moveCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const wanted = args.words[1];
	if (wanted === undefined) {
		notice(
			ctx,
			"kanban: move needs a state or a list — /pi-panel:kanban move <id> <doing|state::doing|state-doing|open|closed>",
			"warning",
		);
		return;
	}
	const target = targetOf(args, ctx);
	if (!target) return;
	const list = listForId(boardConfigFor(target.root, target.project), wanted);
	if (!list) {
		notice(
			ctx,
			`kanban: unknown state or list "${wanted}" for ${target.project}; lists: ${listIdsFor(target.root, target.project)}`,
			"warning",
		);
		return;
	}
	moveToList(ctx, target, list);
}

/** `done <id>`: the `state::done` label (the same as `move <id> state-done`). */
function doneCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const moved = moveItemToList(
		target.root,
		target.project,
		target.number,
		{ label: stateLabel("done") },
		{ actor: humanActor() },
	);
	if (!moved.ok) {
		notice(ctx, `kanban: ${moved.error.message}`, "warning");
		return;
	}
	const item = moved.item;
	const note = moved.note !== undefined ? ` — ${moved.note}` : "";
	notice(ctx, `kanban: ${itemKey(item.project, item.number)} → done${note}`, "info");
}

function commentCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	// everything after the <id> token, verbatim (flags inside the body are text)
	const id = args.words[0];
	const text = id === undefined ? "" : args.text.slice(id.length).trim();
	if (text.length === 0) {
		notice(ctx, "kanban: comment needs text — /pi-panel:kanban comment <id> <text…>", "warning");
		return;
	}
	const target = targetOf(args, ctx);
	if (!target) return;
	const added = addComment(target.root, target.project, target.number, text, { actor: humanActor() });
	if (!added.ok) {
		notice(ctx, `kanban: ${added.error.message}`, "warning");
		return;
	}
	const item = added.item;
	notice(
		ctx,
		`kanban: commented on ${itemKey(item.project, item.number)} (${item.comments} comment${item.comments === 1 ? "" : "s"})`,
		"info",
	);
}

/** `lists [project|--all]`: the board's lists, their counts and the List Options. */
function listsCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	notifyToolResult(ctx, runTool(ctx, taskParams(args, { action: "lists" })));
}

/**
 * `option <show-open|show-closed> <on|off> [--project <id>]`: flip one of the
 * project board's List Options (`Show Open list` / `Show Closed list`) and
 * write it to `projects.json`. The project may also come after the two words.
 */
function optionCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const words = [...args.words];
	let project = args.project;
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index] ?? "";
		if (word === "--project" || word === "-p") {
			const value = words[index + 1];
			if (value !== undefined && !value.startsWith("-")) {
				project = value;
				words.splice(index, 2);
				index -= 1;
			}
			continue;
		}
		if (word.startsWith("--project=")) {
			const value = word.slice("--project=".length);
			if (value.length > 0) project = value;
			words.splice(index, 1);
			index -= 1;
		}
	}
	const option = (words[0] ?? "").toLowerCase().replace(/_/g, "-");
	const onoff = (words[1] ?? "").toLowerCase();
	const field =
		option === "show-open" || option === "showopen"
			? "showOpenList"
			: option === "show-closed" || option === "showclosed"
				? "showClosedList"
				: undefined;
	if (field === undefined || (onoff !== "on" && onoff !== "off")) {
		notice(
			ctx,
			"kanban: option needs show-open|show-closed and on|off — /pi-panel:kanban option <show-open|show-closed> <on|off> [--project <id>]",
			"warning",
		);
		return;
	}
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	let id = nonEmptyString(project);
	if (id === undefined) {
		const projects = listProjects(root);
		if (projects.length === 1) id = projects[0].id;
		else {
			notice(
				ctx,
				projects.length === 0
					? "kanban: option needs --project <id> — no projects yet"
					: `kanban: option needs --project <id> — projects: ${projects.map((entry) => entry.id).join(", ")}`,
				"warning",
			);
			return;
		}
	}
	const wanted = onoff === "on";
	const updated = updateProject(
		id,
		{ board: field === "showOpenList" ? { showOpenList: wanted } : { showClosedList: wanted } },
		root,
	);
	if (!updated.ok) {
		notice(ctx, `kanban: ${updated.error.message}`, "warning");
		return;
	}
	const board = updated.project.board;
	notice(
		ctx,
		`kanban: project ${updated.project.id} List Options: showOpenList=${board.showOpenList} showClosedList=${board.showClosedList}`,
		"info",
	);
}

/**
 * `migrate [project] [--dry-run]`: the board-list migration (idempotent, backs
 * up first). `--dry-run` counts leading (`migrate --dry-run demo`) or trailing
 * (`migrate demo --dry-run`) — a positional project word ends the flag segment,
 * so a trailing flag has to be read here too; after `--` it is escaped text.
 */
function migrateCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const params: Partial<KanbanToolParams> = { action: "migrate" };
	const project = args.project ?? args.words[0];
	if (project !== undefined) params.project = project;
	if (hasFlag(args, "--dry-run")) params.dryRun = true;
	notifyToolResult(ctx, runTool(ctx, params));
}

function projectsCommand(ctx: ExtensionContext): void {
	notifyToolResult(ctx, runTool(ctx, { action: "projects" }));
}

interface ProjectArgs {
	action: string;
	words: string[];
	name?: string;
	id?: string;
	description?: string;
	descSet: boolean;
	repos: string[];
	paths: string[];
	force: boolean;
	error?: string;
}

/**
 * Flags of `/pi-panel:kanban project …`: `--id`, `--name`, `--desc`,
 * `--repo`/`--path` (repeatable), `--force`; `--` ends the flag segment.
 */
function parseProjectArgs(rest: string): ProjectArgs {
	const tokens = wordTokens(rest.trim());
	const out: ProjectArgs = { action: "", words: [], repos: [], paths: [], force: false, descSet: false };
	let freeText = false;
	let index = 0;
	/** The value of a flag at `index`; `null` when it is missing (sets `error`). */
	const value = (flag: string): string | null => {
		const next = tokens[index + 1];
		if (next === undefined) {
			out.error = `${flag} needs a value`;
			return null;
		}
		index += 1;
		return next.value;
	};
	for (; index < tokens.length; index += 1) {
		const token = tokens[index].value;
		if (!freeText) {
			if (token === "--") {
				freeText = true;
				continue;
			}
			if (token === "--force") {
				out.force = true;
				continue;
			}
			if (token === "--id" || token === "--name" || token === "--desc" || token === "--description") {
				const read = value(token);
				if (read === null) return out;
				if (token === "--id") out.id = read;
				else if (token === "--name") out.name = read;
				else {
					out.description = read;
					out.descSet = true;
				}
				continue;
			}
			if (token === "--repo" || token === "--path") {
				const read = value(token);
				if (read === null) return out;
				if (token === "--repo") out.repos.push(read);
				else out.paths.push(read);
				continue;
			}
			if (token.startsWith("--id=")) {
				out.id = token.slice("--id=".length);
				continue;
			}
			if (token.startsWith("--name=")) {
				out.name = token.slice("--name=".length);
				continue;
			}
			if (token.startsWith("--desc=") || token.startsWith("--description=")) {
				out.description = token.slice(token.indexOf("=") + 1);
				out.descSet = true;
				continue;
			}
			if (token.startsWith("--repo=")) {
				out.repos.push(token.slice("--repo=".length));
				continue;
			}
			if (token.startsWith("--path=")) {
				out.paths.push(token.slice("--path=".length));
				continue;
			}
			if (token.startsWith("-")) {
				out.error = `unknown option: ${token}`;
				return out;
			}
		}
		if (out.action.length === 0) out.action = token.toLowerCase();
		else out.words.push(token);
	}
	return out;
}

const PROJECT_USAGE =
	"usage: /pi-panel:kanban project [list|new <name> [--id <id>] [--desc <text>] [--repo <url|path>]… [--path <dir>]…|update <id> [--name <n>] [--desc <text>] [--repo …]… [--path …]…|delete <id> [--force]]";

/** `project list|new|update|delete …` — the human side of project CRUD. */
function projectCommand(args: ProjectArgs, ctx: ExtensionContext): void {
	if (args.error !== undefined) {
		notice(ctx, `kanban: ${args.error}\n${PROJECT_USAGE}`, "warning");
		return;
	}
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	switch (args.action) {
		case "":
		case "list": {
			projectsCommand(ctx);
			return;
		}
		case "new": {
			const name = (args.name ?? args.words.join(" ")).trim();
			if (name.length === 0) {
				notice(ctx, `kanban: project new needs a name\n${PROJECT_USAGE}`, "warning");
				return;
			}
			const created = createProject(
				{
					name,
					...(nonEmptyString(args.id) !== undefined ? { id: args.id } : {}),
					...(args.descSet ? { description: args.description ?? "" } : {}),
					...(args.repos.length > 0 ? { repos: args.repos } : {}),
					...(args.paths.length > 0 ? { paths: args.paths } : {}),
				},
				root,
			);
			if (!created.ok) {
				notice(ctx, `kanban: ${created.error.message}`, "warning");
				return;
			}
			const project = created.project;
			notice(
				ctx,
				`kanban: project ${project.id} created (${project.name}) — add items with /pi-panel:kanban new --project ${project.id} <title>`,
				"info",
			);
			return;
		}
		case "update": {
			const id = args.words[0] ?? nonEmptyString(args.id);
			if (id === undefined) {
				notice(ctx, `kanban: project update needs a project id\n${PROJECT_USAGE}`, "warning");
				return;
			}
			const patch: Parameters<typeof updateProject>[1] = {};
			if (args.name !== undefined) patch.name = args.name;
			if (args.descSet) patch.description = args.description ?? "";
			if (args.repos.length > 0) patch.repos = args.repos;
			if (args.paths.length > 0) patch.paths = args.paths;
			if (Object.keys(patch).length === 0) {
				notice(
					ctx,
					"kanban: project update needs at least one of --name, --desc, --repo, --path",
					"warning",
				);
				return;
			}
			const updated = updateProject(id, patch, root);
			if (!updated.ok) {
				notice(ctx, `kanban: ${updated.error.message}`, "warning");
				return;
			}
			notice(ctx, `kanban: project ${updated.project.id} updated (${updated.project.name})`, "info");
			return;
		}
		case "delete": {
			const id = args.words[0];
			if (id === undefined) {
				notice(ctx, `kanban: project delete needs a project id\n${PROJECT_USAGE}`, "warning");
				return;
			}
			const deleted = deleteProject(id, { force: args.force }, root);
			if (!deleted.ok) {
				notice(ctx, `kanban: ${deleted.error.message}`, "warning");
				return;
			}
			notice(
				ctx,
				`kanban: project ${id} deleted (${deleted.items} item${deleted.items === 1 ? "" : "s"}${deleted.trashed !== null ? `, board moved to ${deleted.trashed}` : ""})`,
				"info",
			);
			return;
		}
		default: {
			notice(
				ctx,
				`kanban: unknown project action "${args.action}"\n${PROJECT_USAGE}`,
				"warning",
			);
		}
	}
}

/** Close (= archive) an item: it leaves the default board, nothing is lost. */
function closeCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const closed = archiveItem(target.root, target.project, target.number, {
		archived: true,
		actor: humanActor(),
	});
	if (!closed.ok) {
		notice(ctx, `kanban: ${closed.error.message}`, "warning");
		return;
	}
	const item = closed.item;
	notice(ctx, `kanban: closed ${itemKey(item.project, item.number)} (reopen with /pi-panel:kanban reopen ${itemKey(item.project, item.number)})`, "info");
}

/** Reopen (= restore) a closed item so it shows up on the board again. */
function reopenCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const reopened = archiveItem(target.root, target.project, target.number, {
		archived: false,
		actor: humanActor(),
	});
	if (!reopened.ok) {
		notice(ctx, `kanban: ${reopened.error.message}`, "warning");
		return;
	}
	const item = reopened.item;
	notice(ctx, `kanban: reopened ${itemKey(item.project, item.number)}`, "info");
}

/**
 * Delete an item for good. A non-closed item is refused (the store's
 * `not-archived` guard) unless `--force` is given: the human is told to close
 * it first or to force it, and nothing is written.
 */
function deleteCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	const target = targetOf(args, ctx);
	if (!target) return;
	const key = itemKey(target.project, target.number);
	const removed = deleteItem(target.root, target.project, target.number, {
		actor: humanActor(),
		...(hasFlag(args, "--force") ? { force: true } : {}),
	});
	if (!removed.ok) {
		if (removed.error.code === "not-archived") {
			notice(
				ctx,
				`kanban: ${key} is not closed — close it first (/pi-panel:kanban close ${key}), or pass --force to delete it anyway`,
				"warning",
			);
			return;
		}
		notice(ctx, `kanban: ${removed.error.message}`, "warning");
		return;
	}
	const cleaned = removed.cleaned.length;
	notice(
		ctx,
		`kanban: deleted ${key}${cleaned > 0 ? ` (${cleaned} reference${cleaned === 1 ? "" : "s"} cleaned)` : ""}`,
		"info",
	);
}

function syncCommand(args: ParsedArgs, ctx: ExtensionContext): void {
	notifyToolResult(ctx, runTool(ctx, taskParams(args, { action: "sync" })));
}

/**
 * Run one kanban subcommand. `rest` is the raw remainder of the line after the
 * subcommand word; the dispatcher has already checked it is in KANBAN_SUBCOMMANDS.
 */
export function runKanbanCommand(sub: string, rest: string, ctx: ExtensionContext): void {
	if (!sessionKanbanConfig(ctx).enabled) {
		notice(ctx, "kanban: disabled (kanban.enabled is false in the pi-panel config)", "warning");
		return;
	}
	const args = parseRest(rest ?? "");
	switch (sub) {
		case "open":
			openCommand(args, ctx);
			return;
		case "board":
			boardCommand(args, ctx);
			return;
		case "new":
			newCommand(args, ctx);
			return;
		case "claim":
			claimCommand(args, ctx);
			return;
		case "release":
			releaseCommand(args, ctx);
			return;
		case "done":
			doneCommand(args, ctx);
			return;
		case "close":
			closeCommand(args, ctx);
			return;
		case "reopen":
			reopenCommand(args, ctx);
			return;
		case "delete":
			deleteCommand(args, ctx);
			return;
		case "move":
			moveCommand(args, ctx);
			return;
		case "comment":
			commentCommand(args, ctx);
			return;
		case "projects":
			projectsCommand(ctx);
			return;
		case "project":
			projectCommand(parseProjectArgs(rest ?? ""), ctx);
			return;
		case "sync":
			syncCommand(args, ctx);
			return;
		case "lists":
			listsCommand(args, ctx);
			return;
		case "option":
			optionCommand(args, ctx);
			return;
		case "migrate":
			migrateCommand(args, ctx);
			return;
		default:
			notice(ctx, `kanban: unknown subcommand "${sub}"`, "warning");
	}
}
