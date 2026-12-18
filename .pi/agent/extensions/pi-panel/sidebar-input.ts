import type { SidebarHit } from "./sidebar.ts";

export type TmuxRunner = (args: string[]) => string;

export function invokeTmux(run: TmuxRunner, args: string[]): string {
	try {
		return run(args).trim();
	} catch {
		return "";
	}
}

export interface MouseInputState {
	buffer: string;
}

export const MOUSE_PREFIX = "\x1b[<";
export const MOUSE_SEQUENCE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
export const MOUSE_PARTIAL_RE = /^\x1b\[<\d{0,4}(;\d{0,4}){0,2}$/;
export const MAX_MOUSE_BUFFER = 4096;
export const MAX_PARTIAL_MOUSE_LENGTH = 32;

/** Last hit whose row matches `row` (hits are searched back to front). */
export function findHit(hits: SidebarHit[], row: number): SidebarHit | undefined {
	for (let i = hits.length - 1; i >= 0; i -= 1) {
		const hit = hits[i];
		if (hit !== undefined && hit.row === row) return hit;
	}
	return undefined;
}

export function feedMouseInput(
	state: MouseInputState,
	chunk: string,
	onClick: (row: number) => void,
	onScroll: (direction: number) => void,
): void {
	let buffer = state.buffer + chunk;
	if (buffer.length > MAX_MOUSE_BUFFER) {
		buffer = buffer.slice(buffer.length - MAX_MOUSE_BUFFER);
	}
	let index = 0;
	for (;;) {
		const start = buffer.indexOf(MOUSE_PREFIX, index);
		if (start < 0) {
			const tail = buffer.slice(index);
			if (tail.endsWith(MOUSE_PREFIX)) {
				state.buffer = MOUSE_PREFIX;
			} else if (tail.endsWith("\x1b[")) {
				state.buffer = "\x1b[";
			} else if (tail.endsWith("\x1b")) {
				state.buffer = "\x1b";
			} else {
				state.buffer = "";
			}
			return;
		}
		const rest = buffer.slice(start);
		const match = MOUSE_SEQUENCE_RE.exec(rest);
		if (match !== null) {
			const button = Number.parseInt(match[1] ?? "", 10);
			const row = Number.parseInt(match[3] ?? "", 10);
			const final = match[4] ?? "";
			if (final === "M") {
				if (button === 0 && row >= 1) onClick(row - 1);
				else if (button === 64) onScroll(-1);
				else if (button === 65) onScroll(1);
			}
			index = start + match[0].length;
			continue;
		}
		if (rest.length < MAX_PARTIAL_MOUSE_LENGTH && MOUSE_PARTIAL_RE.test(rest)) {
			state.buffer = rest;
			return;
		}
		index = start + MOUSE_PREFIX.length;
	}
}

/** Client names (ttys) attached to `sessionId`, empty when the session is detached. */
export function listSessionClients(run: TmuxRunner, sessionId: string): string[] {
	const output = invokeTmux(run, [
		"list-clients",
		"-t",
		sessionId,
		"-F",
		"#{client_name}",
	]);
	const clients: string[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line.length > 0) clients.push(line);
	}
	return clients;
}

/**
 * Click-jump: focus the tmux pane/window an agent card belongs to. With
 * `--all-sessions` the card may belong to an agent in another tmux session:
 * select-window/select-pane only act inside the target window's own session,
 * so a cross-session click switches the attached client(s) instead.
 */
export function jumpToHit(
	run: TmuxRunner,
	env: NodeJS.ProcessEnv,
	serverId: string | undefined,
	hit: SidebarHit,
): void {
	const selfPaneId = env.TMUX_PANE;
	if (hit.serverId !== undefined && hit.serverId !== serverId) return;
	if (hit.paneId === undefined || hit.paneId.length === 0) return;
	if (selfPaneId !== undefined && selfPaneId.length > 0) {
		const selfSessionId = invokeTmux(run, [
			"display-message",
			"-p",
			"-t",
			selfPaneId,
			"#{session_id}",
		]);
		const targetSessionId = invokeTmux(run, [
			"display-message",
			"-p",
			"-t",
			hit.paneId,
			"#{session_id}",
		]);
		if (selfSessionId.length > 0 && targetSessionId.length > 0 && targetSessionId !== selfSessionId) {
			const clients = listSessionClients(run, selfSessionId);
			if (clients.length > 0) {
				for (const client of clients) {
					// `-t <pane>` switches session, current window, and active pane.
					invokeTmux(run, ["switch-client", "-c", client, "-t", hit.paneId]);
				}
				return;
			}
		}
	}
	if (hit.windowId !== undefined && hit.windowId.length > 0) {
		invokeTmux(run, ["select-window", "-t", hit.windowId]);
	}
	invokeTmux(run, ["select-pane", "-t", hit.paneId]);
}
