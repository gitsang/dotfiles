import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { CliOptions, CliStdin } from "./sidebar-cli.ts";
import type { SidebarHit, SidebarLogicalRow } from "./sidebar.ts";
import {
	SIDEBAR_PROTO,
	decodeMessages,
	encodeMessage,
} from "./sidebar-protocol.ts";
import type {
	SidebarAgentRef,
	SidebarClientHello,
	SidebarClientMessage,
	SidebarDaemonFrame,
	SidebarDaemonMessage,
} from "./sidebar-protocol.ts";
import {
	SIDEBAR_CONNECTING_LINE,
	SIDEBAR_STALE_LINE,
	VIEWER_FALLBACK_EXIT,
	runDaemonViewer,
} from "./sidebar-viewer.ts";
import type { DaemonViewerContext } from "./sidebar-viewer.ts";

const tmpRoot = mkdtempSync(join(tmpdir(), "pv-"));

after(() => {
	rmSync(tmpRoot, { recursive: true, force: true });
});

interface FakeStdout {
	stream: { write(chunk: string): boolean; isTTY?: boolean };
	text: () => string;
}

function capture(options: { isTTY?: boolean } = {}): FakeStdout {
	let buffer = "";
	const stream: { write(chunk: string): boolean; isTTY?: boolean } = {
		write(chunk: string): boolean {
			buffer += chunk;
			return true;
		},
	};
	if (options.isTTY !== undefined) stream.isTTY = options.isTTY;
	return { stream, text: () => buffer };
}

interface FakeStdin {
	stdin: CliStdin;
	rawModes: boolean[];
	onCalls: () => number;
	listenerCount: () => number;
	emit: (chunk: Buffer | string) => void;
}

function fakeStdin(): FakeStdin {
	const listeners: Array<(chunk: Buffer | string) => void> = [];
	const rawModes: boolean[] = [];
	let onCalls = 0;
	const stdin: CliStdin = {
		on(event: string, listener: (chunk: Buffer | string) => void): void {
			if (event !== "data") return;
			onCalls += 1;
			listeners.push(listener);
		},
		off(event: string, listener: (chunk: Buffer | string) => void): void {
			if (event !== "data") return;
			const index = listeners.indexOf(listener);
			if (index >= 0) listeners.splice(index, 1);
		},
		setRawMode(mode: boolean): void {
			rawModes.push(mode);
		},
	};
	return {
		stdin,
		rawModes,
		onCalls: () => onCalls,
		listenerCount: () => listeners.length,
		emit: (chunk: Buffer | string) => {
			for (const listener of listeners.slice()) listener(chunk);
		},
	};
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitFor(predicate: () => boolean, timeoutMs = 2000, what = "condition"): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const check = () => {
			if (predicate()) {
				resolve();
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				reject(new Error(`timed out waiting for ${what}`));
				return;
			}
			setTimeout(check, 5);
		};
		check();
	});
}

interface FakeDaemon {
	path: string;
	hellos: SidebarClientHello[];
	resizes: Array<{ t: "resize"; width: number }>;
	toggles: Array<{ t: "toggle"; agentId: string }>;
	messages: SidebarClientMessage[];
	send(message: SidebarDaemonMessage): void;
	closeClients(): void;
	close(): Promise<void>;
}

let daemonSeq = 0;

async function startDaemon(options: { autoHelloOk?: boolean } = {}): Promise<FakeDaemon> {
	const autoHelloOk = options.autoHelloOk !== false;
	const path = join(tmpRoot, `d${daemonSeq}.sock`);
	daemonSeq += 1;
	const hellos: SidebarClientHello[] = [];
	const resizes: Array<{ t: "resize"; width: number }> = [];
	const toggles: Array<{ t: "toggle"; agentId: string }> = [];
	const messages: SidebarClientMessage[] = [];
	const sockets = new Set<Socket>();
	const server: Server = createServer((sock) => {
		sockets.add(sock);
		sock.on("error", () => {});
		sock.on("close", () => {
			sockets.delete(sock);
		});
		let buffer = "";
		sock.on("data", (chunk: Buffer) => {
			const decoded = decodeMessages<SidebarClientMessage>(buffer + chunk.toString("utf8"));
			buffer = decoded.rest;
			for (const message of decoded.messages) {
				messages.push(message);
				if (message.t === "hello") {
					hellos.push(message);
					if (autoHelloOk) {
						const ok: SidebarDaemonMessage = { t: "hello_ok", proto: SIDEBAR_PROTO, pid: process.pid, seq: 1 };
						sock.write(encodeMessage(ok));
					}
				} else if (message.t === "resize") {
					resizes.push(message);
				} else if (message.t === "toggle") {
					toggles.push(message);
				}
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => resolve());
	});
	return {
		path,
		hellos,
		resizes,
		toggles,
		messages,
		send(message: SidebarDaemonMessage): void {
			const text = encodeMessage(message);
			for (const sock of sockets) sock.write(text);
		},
		closeClients(): void {
			for (const sock of sockets) sock.destroy();
		},
		close(): Promise<void> {
			return new Promise<void>((resolve) => {
				for (const sock of sockets) sock.destroy();
				server.close(() => resolve());
				setTimeout(() => resolve(), 200);
			});
		},
	};
}

function frameOf(input: {
	rows: SidebarLogicalRow[];
	hits?: SidebarHit[];
	agents?: SidebarAgentRef[];
	activePaneByWindow?: Record<string, string>;
	width?: number;
	seq?: number;
	storeRecordCount?: number;
	totalRows?: number;
	collapsed?: string[];
	animating?: boolean;
}): SidebarDaemonFrame {
	return {
		t: "frame",
		seq: input.seq ?? 1,
		width: input.width ?? 40,
		totalRows: input.totalRows ?? input.rows.length,
		animating: input.animating ?? false,
		collapsed: input.collapsed ?? [],
		rows: input.rows,
		hits: input.hits ?? [],
		agents: input.agents ?? [],
		activePaneByWindow: input.activePaneByWindow ?? {},
		storeRecordCount: input.storeRecordCount ?? input.rows.length,
	};
}

function makeOptions(overrides: Partial<CliOptions> = {}): CliOptions {
	const options = {
		command: "watch",
		store: "/unused-store",
		intervalMs: 1000,
		exitWhenEmptySeconds: 0,
		allSessions: true,
		windowScope: "all",
		color: true,
		once: false,
		width: 40,
		cols: 0,
		rows: 0,
		mouse: true,
		...overrides,
	};
	return options as CliOptions;
}

interface ViewerHarness {
	ctx: DaemonViewerContext;
	out: FakeStdout;
	stdin: FakeStdin;
	calls: string[][];
	setRows(value: number): void;
	setWidth(value: number): void;
	promise: Promise<number>;
	settled(): boolean;
}

function startViewer(input: {
	socketPath: string;
	options?: Partial<CliOptions>;
	ctx?: Partial<DaemonViewerContext>;
	rows?: number;
	width?: number;
	runOutput?: (args: string[]) => string;
}): ViewerHarness {
	const out = capture();
	const stdin = fakeStdin();
	const calls: string[][] = [];
	let rowsValue = input.rows ?? 5;
	let widthValue = input.width ?? 40;
	const run = (args: string[]): string => {
		calls.push(args.slice());
		return input.runOutput?.(args) ?? "";
	};
	const ctx: DaemonViewerContext = {
		options: makeOptions(input.options),
		env: {},
		run,
		stdout: out.stream,
		stdin: stdin.stdin,
		now: () => Date.now(),
		serverId: "srv-test",
		selfPaneId: "%2",
		hostWindowId: "@1",
		color: true,
		mouse: true,
		resolveRows: () => rowsValue,
		resolveWidth: () => widthValue,
		socketPath: input.socketPath,
		...(input.ctx ?? {}),
	};
	let isSettled = false;
	const promise = runDaemonViewer(ctx).then((code) => {
		isSettled = true;
		return code;
	});
	return {
		ctx,
		out,
		stdin,
		calls,
		setRows: (value: number) => {
			rowsValue = value;
		},
		setWidth: (value: number) => {
			widthValue = value;
		},
		promise,
		settled: () => isSettled,
	};
}

async function stopViewer(h: ViewerHarness): Promise<number> {
	if (!h.settled()) {
		if (h.ctx.mouse) h.stdin.emit("\x03");
		else process.emit("SIGINT");
	}
	return await h.promise;
}

test("viewer sends hello and paints the first frame without clearing the screen", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({
			socketPath: daemon.path,
			rows: 5,
			width: 40,
			ctx: { fallbackOnTimeout: true, connectTimeoutMs: 100 },
		});
		await waitFor(() => daemon.hellos.length === 1, 2000, "hello");
		assert.deepEqual(daemon.hellos[0], {
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			allSessions: true,
			width: 40,
			color: true,
			paneId: "%2",
			windowId: "@1",
		});
		assert.equal("sessionId" in (daemon.hellos[0] as object), false);
		assert.ok(h.out.text().includes(SIDEBAR_CONNECTING_LINE));
		daemon.send(
			frameOf({
				rows: [{ text: "Header" }, { text: "row-one" }, { text: "row-two" }],
				storeRecordCount: 3,
			}),
		);
		await waitFor(() => h!.out.text().includes("row-two"), 2000, "first frame");
		const painted = h.out.text();
		assert.equal(painted.includes("\x1b[2J"), false);
		assert.ok(painted.includes("\x1b[H"));
		assert.ok(painted.includes("\x1b[1;1HHeader\x1b[0m\x1b[K"));
		assert.ok(painted.includes("\x1b[2;1Hrow-one\x1b[0m\x1b[K"));
		assert.ok(painted.includes("\x1b[3;1Hrow-two\x1b[0m\x1b[K"));
		const hide = painted.indexOf("\x1b[?25l");
		const mouseOn = painted.indexOf("\x1b[?1000h\x1b[?1006h");
		const placeholder = painted.indexOf(SIDEBAR_CONNECTING_LINE);
		const firstFrame = painted.indexOf("\x1b[1;1HHeader");
		assert.ok(hide >= 0, "cursor hidden");
		assert.ok(mouseOn > hide, "mouse enabled after cursor hide");
		assert.ok(placeholder > mouseOn, "placeholder written after mouse enable");
		assert.ok(firstFrame > placeholder, "first frame painted after placeholder");
		// hello_ok arrived in time, so the fallback timeout must not fire.
		await delay(160);
		assert.equal(h.settled(), false, "fallback timeout cancelled by hello_ok");
		assert.deepEqual(h.stdin.rawModes, [true]);
		assert.equal(h.stdin.listenerCount(), 1);
		h.stdin.emit("\x03");
		assert.equal(await h.promise, 0);
		const finished = h.out.text();
		assert.deepEqual(h.stdin.rawModes, [true, false]);
		assert.equal(h.stdin.listenerCount(), 0);
		const mouseOff = finished.indexOf("\x1b[?1000l\x1b[?1006l");
		const showCursor = finished.indexOf("\x1b[?25h");
		assert.ok(mouseOff > firstFrame, "mouse disabled on exit");
		assert.ok(showCursor > mouseOff, "cursor restored after mouse disable");
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer resolves the tmux session id once before hello when not allSessions", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({
			socketPath: daemon.path,
			rows: 4,
			width: 40,
			options: { allSessions: false },
			runOutput: (args) => (args[0] === "display-message" ? "$7\n" : ""),
		});
		await waitFor(() => daemon.hellos.length === 1, 2000, "hello");
		assert.equal(daemon.hellos[0]?.allSessions, false);
		assert.equal(daemon.hellos[0]?.sessionId, "$7");
		assert.deepEqual(h.calls, [
			["display-message", "-p", "-t", "%2", "#{session_id}"],
		]);
		daemon.send(frameOf({ rows: [{ text: "only" }], storeRecordCount: 1 }));
		await waitFor(() => h!.out.text().includes("only"));
		await stopViewer(h);
		assert.equal(h.calls.length, 1, "session id resolved once, not per frame");
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer paints the focused variant for the focused agent's rows only", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({ socketPath: daemon.path, rows: 5, width: 40 });
		await waitFor(() => daemon.hellos.length === 1);
		const rows: SidebarLogicalRow[] = [
			{ text: "Header" },
			{ text: "plainA1", focused: "focA1", agentId: "agA" },
			{ text: "plainB1", focused: "focB1", agentId: "agB" },
			{ text: "plainA2", focused: "focA2", agentId: "agA" },
		];
		const agents: SidebarAgentRef[] = [
			{ agentId: "agA", paneId: "%5", windowId: "@1" },
			{ agentId: "agB", paneId: "%6", windowId: "@1" },
		];
		daemon.send(frameOf({ rows, agents, activePaneByWindow: { "@1": "%5" } }));
		await waitFor(() => h!.out.text().includes("focA2"), 2000, "focused paint");
		const first = h.out.text();
		assert.ok(first.includes("\x1b[2;1HfocA1\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[3;1HplainB1\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[4;1HfocA2\x1b[0m\x1b[K"));
		assert.equal(first.includes("plainA1"), false);
		assert.equal(first.includes("focB1"), false);
		// Active pane moves to agB's pane: its card focuses, agA goes plain.
		const beforeSecond = h.out.text().length;
		daemon.send(frameOf({ seq: 2, rows, agents, activePaneByWindow: { "@1": "%6" } }));
		await waitFor(() => h!.out.text().slice(beforeSecond).includes("focB1"));
		const second = h.out.text().slice(beforeSecond);
		assert.ok(second.includes("\x1b[2;1HplainA1\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[3;1HfocB1\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[4;1HplainA2\x1b[0m\x1b[K"));
		assert.equal(second.includes("focA1"), false);
		// color=false: never uses the focused variant.
		const beforeThird = h.out.text().length;
		h.ctx.color = false;
		daemon.send(frameOf({ seq: 3, rows, agents, activePaneByWindow: { "@1": "%6" } }));
		await waitFor(() => h!.out.text().slice(beforeThird).includes("plainB1"));
		const third = h.out.text().slice(beforeThird);
		assert.equal(third.includes("focB1"), false);
		assert.ok(third.includes("\x1b[3;1HplainB1\x1b[0m\x1b[K"));
		assert.equal(await stopViewer(h), 0);
		assert.equal(h.out.text().includes("\x1b[2J"), false);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer focuses every agent that shares the active pane", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({ socketPath: daemon.path, rows: 5, width: 40 });
		await waitFor(() => daemon.hellos.length === 1);
		const rows: SidebarLogicalRow[] = [
			{ text: "Header" },
			{ text: "plainA1", focused: "focA1", agentId: "agA" },
			{ text: "plainB1", focused: "focB1", agentId: "agB" },
			{ text: "plainC1", focused: "focC1", agentId: "agC" },
		];
		const agents: SidebarAgentRef[] = [
			{ agentId: "agA", paneId: "%5", windowId: "@1" },
			{ agentId: "agB", paneId: "%5", windowId: "@1" },
			{ agentId: "agC", paneId: "%6", windowId: "@1" },
		];
		// agA and agB share pane %5: both cards focus when %5 is active.
		daemon.send(frameOf({ rows, agents, activePaneByWindow: { "@1": "%5" } }));
		await waitFor(() => h!.out.text().includes("focB1"), 2000, "shared-pane focused paint");
		const first = h.out.text();
		assert.ok(first.includes("\x1b[2;1HfocA1\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[3;1HfocB1\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[4;1HplainC1\x1b[0m\x1b[K"));
		assert.equal(first.includes("plainA1"), false);
		assert.equal(first.includes("plainB1"), false);
		assert.equal(first.includes("focC1"), false);
		// Active pane moves to agC's pane: only agC focuses, both shared-pane cards go plain.
		const beforeSecond = h.out.text().length;
		daemon.send(frameOf({ seq: 2, rows, agents, activePaneByWindow: { "@1": "%6" } }));
		await waitFor(() => h!.out.text().slice(beforeSecond).includes("focC1"));
		const second = h.out.text().slice(beforeSecond);
		assert.ok(second.includes("\x1b[2;1HplainA1\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[3;1HplainB1\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[4;1HfocC1\x1b[0m\x1b[K"));
		assert.equal(second.includes("focA1"), false);
		assert.equal(second.includes("focB1"), false);
		assert.equal(await stopViewer(h), 0);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer highlights the header row when the sidebar pane itself is focused", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({ socketPath: daemon.path, rows: 4, width: 40 });
		await waitFor(() => daemon.hellos.length === 1);
		const rows: SidebarLogicalRow[] = [
			{ text: "Pi agents · 1", focused: "HEADER-FOCUSED" },
			{ text: "" },
			{ text: "plain-card", focused: "foc-card", agentId: "agA" },
			{ text: "plain-card2", focused: "foc-card2", agentId: "agB" },
		];
		// agA and agB share pane %5; the viewer's own pane is %2.
		const agents: SidebarAgentRef[] = [
			{ agentId: "agA", paneId: "%5", windowId: "@1" },
			{ agentId: "agB", paneId: "%5", windowId: "@1" },
		];
		// active pane is the viewer's own pane (%2): header focused, cards plain
		daemon.send(frameOf({ rows, agents, activePaneByWindow: { "@1": "%2" } }));
		await waitFor(() => h!.out.text().includes("HEADER-FOCUSED"), 2000, "header focus paint");
		const first = h.out.text();
		assert.ok(first.includes("\x1b[1;1HHEADER-FOCUSED\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[3;1Hplain-card\x1b[0m\x1b[K"));
		assert.ok(first.includes("\x1b[4;1Hplain-card2\x1b[0m\x1b[K"));
		assert.equal(first.includes("foc-card"), false);
		assert.equal(first.includes("foc-card2"), false);
		// active pane moves to the shared agent pane: header plain, both cards focused
		const beforeSecond = h.out.text().length;
		daemon.send(frameOf({ seq: 2, rows, agents, activePaneByWindow: { "@1": "%5" } }));
		await waitFor(() => h!.out.text().slice(beforeSecond).includes("foc-card2"));
		const second = h.out.text().slice(beforeSecond);
		assert.ok(second.includes("\x1b[1;1HPi agents · 1\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[3;1Hfoc-card\x1b[0m\x1b[K"));
		assert.ok(second.includes("\x1b[4;1Hfoc-card2\x1b[0m\x1b[K"));
		assert.equal(await stopViewer(h), 0);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer scrolls locally and routes clicks to the daemon", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		const rows: SidebarLogicalRow[] = Array.from({ length: 10 }, (_, index) => ({ text: `r${index}` }));
		h = startViewer({ socketPath: daemon.path, rows: 4, width: 40 });
		await waitFor(() => daemon.hellos.length === 1);
		daemon.send(
			frameOf({
				rows,
				hits: [
					{ row: 4, kind: "jump", agentId: "ag-jump", paneId: "%9", windowId: "@2", serverId: "srv-test" },
					{ row: 5, kind: "toggle", agentId: "ag-x" },
				],
				storeRecordCount: 10,
			}),
		);
		await waitFor(() => h!.out.text().includes("\x1b[4;1Hr3\x1b[0m\x1b[K"), 2000, "initial viewport");
		assert.ok(h.out.text().includes("\x1b[1;1Hr0\x1b[0m\x1b[K"));
		assert.equal(h.out.text().includes("\x1b[1;1Hr4"), false);
		const messagesBeforeScroll = daemon.messages.length;
		// wheel down: +3 → offset 3 → viewport r3..r6
		h.stdin.emit("\x1b[<65;5;3M");
		await waitFor(() => h!.out.text().includes("\x1b[4;1Hr6\x1b[0m\x1b[K"), 2000, "scroll +3");
		let painted = h.out.text();
		assert.ok(painted.includes("\x1b[1;1Hr3\x1b[0m\x1b[K"));
		assert.equal(daemon.messages.length, messagesBeforeScroll, "scroll must not talk to the daemon");
		// wheel down again: offset 6 (max: 10 rows - 4 viewport) → r6..r9
		h.stdin.emit("\x1b[<65;5;3M");
		await waitFor(() => h!.out.text().includes("\x1b[4;1Hr9\x1b[0m\x1b[K"), 2000, "scroll +6");
		painted = h.out.text();
		assert.ok(painted.includes("\x1b[1;1Hr6\x1b[0m\x1b[K"));
		// Clamped: another wheel down is a no-op (no bytes written).
		const atMaxLength = h.out.text().length;
		h.stdin.emit("\x1b[<65;5;3M");
		await delay(30);
		assert.equal(h.out.text().length, atMaxLength, "scroll clamps at maxScrollOffset");
		// wheel up: -3 → offset 3 → r3..r6 again
		h.stdin.emit("\x1b[<64;5;3M");
		await waitFor(() => h!.out.text().slice(atMaxLength).includes("\x1b[2;1Hr4"), 2000, "scroll up");
		const afterUp = h.out.text().slice(atMaxLength);
		assert.ok(afterUp.includes("\x1b[1;1Hr3\x1b[0m\x1b[K"));
		assert.ok(afterUp.includes("\x1b[3;1Hr5\x1b[0m\x1b[K"));
		assert.ok(afterUp.includes("\x1b[4;1Hr6\x1b[0m\x1b[K"));
		// Click the toggle hit: logical row 5 - scrollOffset 3 = viewport row 2 → y=3.
		h.stdin.emit("\x1b[<0;5;3M");
		await waitFor(() => daemon.toggles.length === 1, 2000, "toggle sent");
		assert.deepEqual(daemon.toggles[0], { t: "toggle", agentId: "ag-x" });
		// Click the jump hit: logical row 4 - scrollOffset 3 = viewport row 1 → y=2.
		h.stdin.emit("\x1b[<0;5;2M");
		await waitFor(() => h!.calls.some((call) => call[0] === "select-pane"), 2000, "jump");
		assert.deepEqual(h.calls, [
			["select-window", "-t", "@2"],
			["select-pane", "-t", "%9"],
		]);
		// A click on a row without a hit does nothing.
		h.stdin.emit("\x1b[<0;5;4M");
		await delay(20);
		assert.deepEqual(
			daemon.messages.map((message) => message.t),
			["hello", "toggle"],
		);
		assert.equal(await stopViewer(h), 0);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer re-resolves rows on SIGWINCH and sends resize only when the width changes", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({ socketPath: daemon.path, rows: 4, width: 40 });
		await waitFor(() => daemon.hellos.length === 1);
		const rows: SidebarLogicalRow[] = Array.from({ length: 6 }, (_, index) => ({ text: `v${index}` }));
		daemon.send(frameOf({ rows, width: 40, storeRecordCount: 6 }));
		await waitFor(() => h!.out.text().includes("\x1b[4;1Hv3\x1b[0m\x1b[K"), 2000, "first frame");
		// Unchanged width: no resize message, cached frame reused.
		process.emit("SIGWINCH");
		await delay(20);
		assert.equal(daemon.resizes.length, 0);
		// Wider terminal + shorter pane: resize sent, cached frame re-sliced to 2 rows.
		const beforeResize = h.out.text().length;
		h.setWidth(60);
		h.setRows(2);
		process.emit("SIGWINCH");
		await waitFor(() => daemon.resizes.length === 1, 2000, "resize message");
		assert.deepEqual(daemon.resizes[0], { t: "resize", width: 60 });
		// Rows 3 and 4 of the old paint are cleared because the viewport shrank.
		await waitFor(() => h!.out.text().slice(beforeResize).includes("\x1b[3;1H\x1b[0m\x1b[K"), 2000, "shrunk viewport clear");
		const afterResize = h.out.text().length;
		daemon.send(
			frameOf({
				seq: 2,
				rows: rows.map((row, index) => ({ text: `w${index}` })),
				width: 60,
				storeRecordCount: 6,
			}),
		);
		await waitFor(() => h!.out.text().slice(afterResize).includes("\x1b[2;1Hw1\x1b[0m\x1b[K"), 2000, "new-width frame");
		const repaint = h.out.text().slice(afterResize);
		assert.ok(repaint.includes("\x1b[1;1Hw0\x1b[0m\x1b[K"));
		assert.equal(repaint.includes("w2"), false, "viewport clipped to 2 rows");
		assert.equal(await stopViewer(h), 0);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer marks the frame stale on socket loss and full-repaints after reconnect", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({
			socketPath: daemon.path,
			rows: 4,
			width: 40,
			ctx: { reconnectBaseMs: 20, reconnectMaxMs: 60 },
		});
		await waitFor(() => daemon.hellos.length === 1);
		const rows: SidebarLogicalRow[] = [
			{ text: "alpha" },
			{ text: "beta" },
			{ text: "gamma" },
			{ text: "delta" },
		];
		daemon.send(frameOf({ rows, storeRecordCount: 4 }));
		await waitFor(() => h!.out.text().includes("\x1b[4;1Hdelta\x1b[0m\x1b[K"), 2000, "first frame");
		const beforeDrop = h.out.text().length;
		daemon.closeClients();
		await waitFor(() => h!.out.text().slice(beforeDrop).includes(SIDEBAR_STALE_LINE), 2000, "stale marker");
		const staleChunk = h.out.text().slice(beforeDrop);
		assert.ok(staleChunk.includes(`\x1b[4;1H${SIDEBAR_STALE_LINE}\x1b[0m\x1b[K`));
		assert.equal(staleChunk.includes("delta"), false, "last visible row replaced by stale marker");
		// Reconnect: a second hello with the same shape is sent.
		await waitFor(() => daemon.hellos.length === 2, 2000, "reconnect hello");
		assert.deepEqual(daemon.hellos[1], daemon.hellos[0]);
		const afterReconnect = h.out.text().length;
		daemon.send(frameOf({ seq: 2, rows, storeRecordCount: 4 }));
		await waitFor(() => h!.out.text().slice(afterReconnect).includes("\x1b[1;1Halpha"), 2000, "full repaint");
		const repaint = h.out.text().slice(afterReconnect);
		assert.ok(repaint.includes("\x1b[1;1Halpha\x1b[0m\x1b[K"));
		assert.ok(repaint.includes("\x1b[4;1Hdelta\x1b[0m\x1b[K"));
		assert.equal(repaint.includes(SIDEBAR_STALE_LINE), false, "stale marker cleared by repaint");
		assert.equal(repaint.includes("\x1b[2J"), false);
		daemon.send(frameOf({ seq: 3, rows, storeRecordCount: 4 }));
		assert.equal(await stopViewer(h), 0);
		const finished = h.out.text();
		assert.ok(finished.includes("\x1b[?25h"));
		assert.ok(finished.includes("\x1b[?1000l\x1b[?1006l"));
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});

test("viewer returns the fallback exit code when no daemon is reachable in time", { timeout: 10000 }, async () => {
	const missing = join(tmpRoot, "missing.sock");
	const h = startViewer({
		socketPath: missing,
		rows: 4,
		width: 40,
		ctx: { fallbackOnTimeout: true, connectTimeoutMs: 120, reconnectBaseMs: 20, reconnectMaxMs: 40 },
	});
	const started = Date.now();
	const code = await h.promise;
	const elapsed = Date.now() - started;
	assert.equal(code, VIEWER_FALLBACK_EXIT);
	assert.equal(VIEWER_FALLBACK_EXIT, 3);
	assert.ok(elapsed >= 100, `resolved too early: ${elapsed}ms`);
	assert.ok(elapsed < 2000, `resolved too late: ${elapsed}ms`);
	const painted = h.out.text();
	assert.ok(painted.includes(SIDEBAR_CONNECTING_LINE));
	assert.ok(painted.includes("\x1b[?25h"), "cursor restored before returning");
	assert.ok(painted.includes("\x1b[?1000l\x1b[?1006l"), "mouse disabled before returning");
	assert.deepEqual(h.stdin.rawModes, [true, false]);
	assert.equal(h.stdin.listenerCount(), 0);
	// The reconnect timer was cleared: nothing else fires if we wait a bit.
	await delay(80);
	assert.equal(h.settled(), true);
});

test("viewer exits after the empty-store grace period and not while records exist", { timeout: 10000 }, async () => {
	const daemon = await startDaemon();
	let h: ViewerHarness | null = null;
	try {
		h = startViewer({
			socketPath: daemon.path,
			rows: 4,
			width: 40,
			options: { exitWhenEmptySeconds: 0.3 },
		});
		await waitFor(() => daemon.hellos.length === 1);
		daemon.send(frameOf({ rows: [{ text: "busy" }], storeRecordCount: 2 }));
		await waitFor(() => h!.out.text().includes("busy"), 2000, "non-empty frame");
		await delay(700);
		assert.equal(h.settled(), false, "must not exit while records exist");
		const emptyAt = Date.now();
		daemon.send(frameOf({ seq: 2, rows: [{ text: "… empty" }], storeRecordCount: 0 }));
		assert.equal(await h.promise, 0);
		const elapsed = Date.now() - emptyAt;
		assert.ok(elapsed >= 250, `exited too early: ${elapsed}ms`);
		assert.ok(elapsed < 2000, `exited too late: ${elapsed}ms`);
		const painted = h.out.text();
		assert.ok(painted.includes("\x1b[?1000l\x1b[?1006l"));
		assert.ok(painted.includes("\x1b[?25h"));
		assert.deepEqual(h.stdin.rawModes, [true, false]);
	} finally {
		if (h !== null) await stopViewer(h).catch(() => 0);
		await daemon.close();
	}
});
