import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "./testing.ts";
import {
	installUiBridge,
	UiPromptManager,
	type UiDialogOptions,
	type UiDialogTarget,
	type UiPromptRequester,
} from "./ui-bridge.ts";
import type { UiPromptOutcome } from "./protocol.ts";

interface FakeSink {
	frames: Record<string, unknown>[];
	fail: boolean;
	send(message: unknown): boolean;
}

function createSink(): FakeSink {
	const sink: FakeSink = {
		frames: [],
		fail: false,
		send(message: unknown) {
			if (sink.fail) return false;
			sink.frames.push(message as Record<string, unknown>);
			return true;
		},
	};
	return sink;
}

function promptFrames(sink: FakeSink): Record<string, unknown>[] {
	return sink.frames.filter((frame) => frame.type === "ui_prompt");
}

function settledFrames(sink: FakeSink): Record<string, unknown>[] {
	return sink.frames.filter((frame) => frame.type === "ui_prompt_settled");
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

interface FakeUi {
	confirmCalls: { title: string; message: string; opts?: UiDialogOptions }[];
	selectCalls: { title: string; options: string[]; opts?: UiDialogOptions }[];
	inputCalls: { title: string; placeholder?: string; opts?: UiDialogOptions }[];
	editorCalls: { title: string; prefill?: string; extra?: unknown }[];
}

function createFakeUi(): { ui: UiDialogTarget; calls: FakeUi } {
	const calls: FakeUi = { confirmCalls: [], selectCalls: [], inputCalls: [], editorCalls: [] };
	const ui: UiDialogTarget = {
		confirm: async (title, message, opts) => {
			calls.confirmCalls.push({ title, message, ...(opts !== undefined ? { opts } : {}) });
			return true;
		},
		select: async (title, options, opts) => {
			calls.selectCalls.push({ title, options, ...(opts !== undefined ? { opts } : {}) });
			return options[0];
		},
		input: async (title, placeholder, opts) => {
			calls.inputCalls.push({ title, ...(placeholder !== undefined ? { placeholder } : {}), ...(opts !== undefined ? { opts } : {}) });
			return "typed";
		},
		editor: async (title, prefill, ...rest) => {
			calls.editorCalls.push({ title, ...(prefill !== undefined ? { prefill } : {}), ...(rest.length > 0 ? { extra: rest } : {}) });
			return "edited";
		},
	};
	return { ui, calls };
}

function createManager(sink: FakeSink, options: { maxTimeoutMs?: number; sessionId?: string } = {}): UiPromptManager {
	let counter = 0;
	return new UiPromptManager({
		sessionId: options.sessionId ?? "sess-ui",
		send: (message) => sink.send(message),
		...(options.maxTimeoutMs !== undefined ? { maxTimeoutMs: options.maxTimeoutMs } : {}),
		createRequestId: () => `req-${++counter}`,
	});
}

test("web mode: confirm/select/input/editor prompt frames and outcome mapping", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui, calls } = createFakeUi();
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	assert.ok(restore);
	t.after(() => restore());

	// confirm (answered true)
	const confirmPromise = ui.confirm("Confirm?", "Proceed?");
	await waitFor(() => promptFrames(sink).length === 1);
	const confirmPrompt = promptFrames(sink)[0] as Record<string, unknown>;
	assert.deepEqual(confirmPrompt, {
		type: "ui_prompt",
		requestId: "req-1",
		sessionId: "sess-ui",
		kind: "confirm",
		title: "Confirm?",
		message: "Proceed?",
		timeoutMs: 300000,
	});
	assert.equal(manager.resolve("req-1", { answered: true, confirmed: true }), true);
	assert.equal(await confirmPromise, true);
	assert.deepEqual(settledFrames(sink)[0], {
		type: "ui_prompt_settled",
		requestId: "req-1",
		sessionId: "sess-ui",
		outcome: { answered: true, confirmed: true },
		source: "web",
	});

	// confirm (answered false / cancelled / confirmed false)
	const confirmFalse = ui.confirm("Confirm?", "No?");
	await waitFor(() => promptFrames(sink).length === 2);
	manager.resolve("req-2", { answered: true, confirmed: false });
	assert.equal(await confirmFalse, false);

	const confirmCancelled = ui.confirm("Confirm?", "Cancel?");
	await waitFor(() => promptFrames(sink).length === 3);
	manager.resolve("req-3", { answered: false, cancelled: true });
	assert.equal(await confirmCancelled, false);

	// select
	const selectPromise = ui.select("Pick one", ["A", "B", "C"]);
	await waitFor(() => promptFrames(sink).length === 4);
	const selectPrompt = promptFrames(sink)[3] as Record<string, unknown>;
	assert.deepEqual(selectPrompt, {
		type: "ui_prompt",
		requestId: "req-4",
		sessionId: "sess-ui",
		kind: "select",
		title: "Pick one",
		options: ["A", "B", "C"],
		timeoutMs: 300000,
	});
	manager.resolve("req-4", { answered: true, value: "B" });
	assert.equal(await selectPromise, "B");

	const selectCancel = ui.select("Pick one", ["A"]);
	await waitFor(() => promptFrames(sink).length === 5);
	manager.resolve("req-5", { answered: false, cancelled: true });
	assert.equal(await selectCancel, undefined);

	// input (placeholder included, non-empty answer and empty string answer)
	const inputPromise = ui.input("Name", "type here");
	await waitFor(() => promptFrames(sink).length === 6);
	assert.deepEqual(promptFrames(sink)[5], {
		type: "ui_prompt",
		requestId: "req-6",
		sessionId: "sess-ui",
		kind: "input",
		title: "Name",
		placeholder: "type here",
		timeoutMs: 300000,
	});
	manager.resolve("req-6", { answered: true, value: "hello" });
	assert.equal(await inputPromise, "hello");

	const inputEmpty = ui.input("Name");
	await waitFor(() => promptFrames(sink).length === 7);
	assert.equal("placeholder" in (promptFrames(sink)[6] as object), false);
	manager.resolve("req-7", { answered: true, value: "" });
	assert.equal(await inputEmpty, "");

	// editor
	const editorPromise = ui.editor("Edit", "draft text");
	await waitFor(() => promptFrames(sink).length === 8);
	assert.deepEqual(promptFrames(sink)[7], {
		type: "ui_prompt",
		requestId: "req-8",
		sessionId: "sess-ui",
		kind: "editor",
		title: "Edit",
		prefill: "draft text",
		timeoutMs: 300000,
	});
	manager.resolve("req-8", { answered: true, value: "final text" });
	assert.equal(await editorPromise, "final text");

	// originals were never called in web mode
	assert.deepEqual(calls, { confirmCalls: [], selectCalls: [], inputCalls: [], editorCalls: [] });
	assert.equal(settledFrames(sink).length, 8);
	assert.ok(settledFrames(sink).every((frame) => frame.source === "web"));
});

test("timeout: dialog timeout bounds the web prompt and resolves with cancel value", async (t) => {
	const sink = createSink();
	const manager = createManager(sink, { maxTimeoutMs: 500 });
	const { ui } = createFakeUi();
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	t.after(() => restore?.());

	const confirmPromise = ui.confirm("Timed", "Quick", { timeout: 20 });
	await waitFor(() => promptFrames(sink).length === 1);
	assert.equal(promptFrames(sink)[0]?.timeoutMs, 20);
	const started = Date.now();
	assert.equal(await confirmPromise, false);
	assert.ok(Date.now() - started < 400);
	assert.deepEqual(settledFrames(sink)[0], {
		type: "ui_prompt_settled",
		requestId: "req-1",
		sessionId: "sess-ui",
		outcome: { answered: false, cancelled: true },
		source: "timeout",
	});

	// Dialog timeout larger than the local cap is clamped to the cap.
	const selectPromise = ui.select("Capped", ["A"], { timeout: 999_999 });
	await waitFor(() => promptFrames(sink).length === 2);
	assert.equal(promptFrames(sink)[1]?.timeoutMs, 500);
	manager.resolve("req-2", { answered: true, value: "A" });
	assert.equal(await selectPromise, "A");

	// input timeout resolves undefined
	const inputPromise = ui.input("Slow", undefined, { timeout: 15 });
	assert.equal(await inputPromise, undefined);
	assert.equal(settledFrames(sink).at(-1)?.source, "timeout");
});

test("both mode: web answer wins and abandons the terminal dialog", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const terminal = deferred<boolean>();
	const terminalOpts: UiDialogOptions[] = [];
	const { ui } = createFakeUi();
	ui.confirm = async (_title, _message, opts) => {
		terminalOpts.push(opts ?? {});
		return terminal.promise;
	};
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "both", prompts: manager });
	t.after(() => restore?.());

	const promise = ui.confirm("Race", "Web first?");
	await waitFor(() => promptFrames(sink).length === 1);
	assert.equal(terminalOpts.length, 1, "terminal dialog started concurrently");
	const signal = terminalOpts[0]?.signal;
	assert.ok(signal instanceof AbortSignal);
	assert.equal(signal.aborted, false);

	manager.resolve("req-1", { answered: true, confirmed: true });
	assert.equal(await promise, true);
	assert.equal(signal.aborted, true, "terminal dialog signal aborted when web wins");
	assert.deepEqual(settledFrames(sink), [
		{
			type: "ui_prompt_settled",
			requestId: "req-1",
			sessionId: "sess-ui",
			outcome: { answered: true, confirmed: true },
			source: "web",
		},
	]);

	// Late terminal resolution does not emit another settled frame
	terminal.resolve(false);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(settledFrames(sink).length, 1);
});

test("both mode: terminal answer wins and web prompt becomes unresolvable", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const confirmResult = deferred<boolean>();
	const selectResult = deferred<string | undefined>();
	const inputResult = deferred<string | undefined>();
	const { ui, calls } = createFakeUi();
	ui.confirm = async (_title, _message, opts) => {
		calls.confirmCalls.push({ title: "t", message: "m", ...(opts ? { opts } : {}) });
		return confirmResult.promise;
	};
	ui.select = async (title, options, opts) => {
		calls.selectCalls.push({ title, options, ...(opts ? { opts } : {}) });
		return selectResult.promise;
	};
	ui.input = async (title, placeholder, opts) => {
		calls.inputCalls.push({ title, ...(placeholder ? { placeholder } : {}), ...(opts ? { opts } : {}) });
		return inputResult.promise;
	};
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "both", prompts: manager });
	t.after(() => restore?.());

	const confirmPromise = ui.confirm("T", "M");
	await waitFor(() => promptFrames(sink).length === 1 && calls.confirmCalls.length === 1);
	confirmResult.resolve(true);
	assert.equal(await confirmPromise, true);
	assert.deepEqual(settledFrames(sink)[0], {
		type: "ui_prompt_settled",
		requestId: "req-1",
		sessionId: "sess-ui",
		outcome: { answered: true, confirmed: true },
		source: "terminal",
	});
	assert.equal(manager.resolve("req-1", { answered: true, confirmed: false }), false);

	// Terminal cancel (undefined) maps to cancelled outcome and undefined return
	const selectPromise = ui.select("Pick", ["A", "B"]);
	await waitFor(() => promptFrames(sink).length === 2);
	selectResult.resolve(undefined);
	assert.equal(await selectPromise, undefined);
	assert.deepEqual(settledFrames(sink)[1], {
		type: "ui_prompt_settled",
		requestId: "req-2",
		sessionId: "sess-ui",
		outcome: { answered: false, cancelled: true },
		source: "terminal",
	});

	// Terminal input answer
	const inputPromise = ui.input("Type");
	await waitFor(() => promptFrames(sink).length === 3);
	inputResult.resolve("terminal text");
	assert.equal(await inputPromise, "terminal text");
	assert.deepEqual(settledFrames(sink)[2]?.outcome, { answered: true, value: "terminal text" });
	assert.equal(settledFrames(sink)[2]?.source, "terminal");
});

test("both mode with editor passes a signal best-effort and races the terminal", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const terminal = deferred<string | undefined>();
	const extraArgs: unknown[] = [];
	const { ui } = createFakeUi();
	ui.editor = async (_title: string, _prefill?: string, ...rest: unknown[]) => {
		extraArgs.push(...rest);
		return terminal.promise;
	};
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "both", prompts: manager });
	t.after(() => restore?.());

	const promise = ui.editor("Edit", "prefill");
	await waitFor(() => promptFrames(sink).length === 1);
	assert.equal(promptFrames(sink)[0]?.prefill, "prefill");
	assert.equal(extraArgs.length, 1);
	assert.ok((extraArgs[0] as UiDialogOptions).signal instanceof AbortSignal);
	terminal.resolve("terminal edit");
	assert.equal(await promise, "terminal edit");
	assert.equal(settledFrames(sink)[0]?.source, "terminal");
});

test("both mode outside TUI (rpc) is web-only", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui, calls } = createFakeUi();
	const restore = installUiBridge(ui, { mode: "rpc", uiPrompt: "both", prompts: manager });
	t.after(() => restore?.());

	const promise = ui.confirm("Remote", "Only web?");
	await waitFor(() => promptFrames(sink).length === 1);
	assert.equal(calls.confirmCalls.length, 0);
	manager.resolve("req-1", { answered: true, confirmed: true });
	assert.equal(await promise, true);
});

test("both mode timeout aborts the terminal dialog", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const terminal = deferred<boolean>();
	let terminalSignal: AbortSignal | undefined;
	const { ui } = createFakeUi();
	ui.confirm = async (_title, _message, opts) => {
		terminalSignal = opts?.signal;
		return terminal.promise;
	};
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "both", prompts: manager });
	t.after(() => restore?.());

	const promise = ui.confirm("Timed race", "M", { timeout: 20 });
	assert.equal(await promise, false);
	assert.equal(terminalSignal?.aborted, true);
	assert.equal(settledFrames(sink)[0]?.source, "timeout");
	assert.deepEqual(settledFrames(sink)[0]?.outcome, { answered: false, cancelled: true });
	terminal.resolve(true);
});

test("caller AbortSignal settles pending prompt as aborted; pre-aborted signals do not prompt", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui } = createFakeUi();
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	t.after(() => restore?.());

	const preAborted = new AbortController();
	preAborted.abort();
	assert.equal(await ui.confirm("Pre", "aborted", { signal: preAborted.signal }), false);
	assert.equal(await ui.select("Pre", ["A"], { signal: preAborted.signal }), undefined);
	assert.equal(await ui.input("Pre", undefined, { signal: preAborted.signal }), undefined);
	assert.equal(promptFrames(sink).length, 0);

	const controller = new AbortController();
	const pending = ui.confirm("Abort me", "M", { signal: controller.signal });
	await waitFor(() => promptFrames(sink).length === 1);
	controller.abort();
	assert.equal(await pending, false);
	assert.deepEqual(settledFrames(sink)[0], {
		type: "ui_prompt_settled",
		requestId: "req-1",
		sessionId: "sess-ui",
		outcome: { answered: false, cancelled: true },
		source: "aborted",
	});
	assert.equal(manager.pendingCount(), 0);
});

test("cancelAll settles pending prompts; cancelWebOnly keeps terminal-capable prompts", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui } = createFakeUi();
	let counter = 0;
	const scopedManager = new UiPromptManager({
		sessionId: "sess-ui",
		send: (message) => sink.send(message),
		createRequestId: () => `req-${++counter}`,
	});
	const restoreWeb = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: scopedManager });
	t.after(() => restoreWeb?.());

	const first = ui.confirm("One", "M");
	await waitFor(() => promptFrames(sink).length === 1);

	// Install a both-mode bridge on a second ui object sharing the same manager
	const terminal = deferred<boolean>();
	const { ui: ui2 } = createFakeUi();
	ui2.confirm = async () => terminal.promise;
	const restoreBoth = installUiBridge(ui2, { mode: "tui", uiPrompt: "both", prompts: scopedManager });
	t.after(() => restoreBoth?.());
	const second = ui2.confirm("Two", "M");
	await waitFor(() => promptFrames(sink).length === 2);

	scopedManager.cancelWebOnly("aborted");
	assert.equal(await first, false);
	assert.equal(scopedManager.pendingCount(), 1);
	terminal.resolve(true);
	assert.equal(await second, true);
	assert.deepEqual(
		settledFrames(sink).map((frame) => frame.source),
		["aborted", "terminal"],
	);

	// cancelAll settles everything
	const third = ui.input("Three");
	await waitFor(() => promptFrames(sink).length === 3);
	manager.cancelAll("aborted");
	scopedManager.cancelAll("aborted");
	assert.equal(await third, undefined);
	assert.equal(scopedManager.pendingCount(), 0);
});

test("unreachable daemon: web-only prompt settles immediately, both-mode still prefers terminal", async (t) => {
	const sink = createSink();
	sink.fail = true;
	const manager = createManager(sink);
	const { ui } = createFakeUi();
	const restore = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	t.after(() => restore?.());

	assert.equal(await ui.confirm("Offline", "M"), false);
	assert.equal(manager.pendingCount(), 0);
	assert.equal(sink.frames.length, 0);

	// both-mode with failing send waits for the terminal answer
	const terminal = deferred<boolean>();
	const { ui: ui2 } = createFakeUi();
	ui2.confirm = async () => terminal.promise;
	const restoreBoth = installUiBridge(ui2, { mode: "tui", uiPrompt: "both", prompts: manager });
	t.after(() => restoreBoth?.());
	const pending = ui2.confirm("Offline both", "M");
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(manager.pendingCount(), 1);
	terminal.resolve(true);
	assert.equal(await pending, true);
});

test("restore puts originals back and installing twice never stacks wrappers", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui, calls } = createFakeUi();
	const original = {
		confirm: ui.confirm,
		select: ui.select,
		input: ui.input,
		editor: ui.editor,
	};

	const restore1 = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	assert.ok(restore1);
	assert.notEqual(ui.confirm, original.confirm);

	// Second install replaces the first wrapper (calls the stored restore first)
	const restore2 = installUiBridge(ui, { mode: "tui", uiPrompt: "web", prompts: manager });
	assert.ok(restore2);

	const pending = ui.confirm("Once", "Only once?");
	await waitFor(() => promptFrames(sink).length === 1);
	manager.resolve(promptFrames(sink)[0]?.requestId as string, { answered: true, confirmed: true });
	assert.equal(await pending, true);
	assert.equal(calls.confirmCalls.length, 0, "original terminal confirm not called in web mode");

	// Calling the stale restore1 must not clobber the current wrapper
	restore1?.();
	assert.ok(ui.confirm !== original.confirm);
	const pending2 = ui.confirm("Twice", "Still wrapped?");
	await waitFor(() => promptFrames(sink).length === 2);
	manager.resolve(promptFrames(sink)[1]?.requestId as string, { answered: true, confirmed: true });
	assert.equal(await pending2, true);

	// Current restore restores every original
	restore2?.();
	assert.equal(ui.confirm, original.confirm);
	assert.equal(ui.select, original.select);
	assert.equal(ui.input, original.input);
	assert.equal(ui.editor, original.editor);

	// Calling originals again does not emit prompts
	const count = sink.frames.length;
	assert.equal(await ui.confirm("After", "restore"), true);
	assert.equal(await ui.select("After", ["Z"]), "Z");
	assert.equal(await ui.input("After"), "typed");
	assert.equal(await ui.editor("After"), "edited");
	assert.equal(sink.frames.length, count);
	assert.equal(calls.confirmCalls.length, 1);

	// Restoring again is a safe no-op
	restore2?.();
	assert.equal(ui.confirm, original.confirm);
});

test("installUiBridge returns null when off or when ui methods are missing", () => {
	const sink = createSink();
	const manager = createManager(sink);
	const { ui } = createFakeUi();
	assert.equal(installUiBridge(ui, { mode: "tui", uiPrompt: "off", prompts: manager }), null);
	const partial = { confirm: ui.confirm, select: ui.select } as unknown as UiDialogTarget;
	assert.equal(installUiBridge(partial, { mode: "tui", uiPrompt: "web", prompts: manager }), null);
	assert.equal(partial.confirm, ui.confirm);
});

test("bridge failures never throw into the session", async (t) => {
	const warnings: string[] = [];
	const { ui, calls } = createFakeUi();
	const broken: UiPromptRequester = {
		request: async () => {
			throw new Error("prompt transport exploded");
		},
	};
	const restore = installUiBridge(ui, {
		mode: "tui",
		uiPrompt: "web",
		prompts: broken,
		warn: (message) => warnings.push(message),
	});
	t.after(() => restore?.());

	assert.equal(await ui.confirm("Boom", "M"), false);
	assert.equal(await ui.select("Boom", ["A"]), undefined);
	assert.equal(await ui.input("Boom"), undefined);
	assert.equal(await ui.editor("Boom"), undefined);
	assert.equal(warnings.length, 4);
	assert.equal(calls.confirmCalls.length, 0);
});

test("manager ignores unknown requestIds and normalizes web outcomes", async (t) => {
	const sink = createSink();
	const manager = createManager(sink);
	assert.equal(manager.resolve("missing", { answered: true }), false);

	let outcome: UiPromptOutcome | undefined;
	const promise = manager.request("confirm", "Title", { details: { message: "Msg" } });
	await waitFor(() => promptFrames(sink).length === 1);
	const requestId = promptFrames(sink)[0]?.requestId as string;
	assert.equal(manager.pendingCount(), 1);
	assert.equal(manager.resolve(requestId, { answered: true, confirmed: true, value: "ignored" }), true);
	outcome = await promise;
	assert.deepEqual(outcome, { answered: true, confirmed: true, value: "ignored" });
	assert.equal(manager.pendingCount(), 0);
	assert.deepEqual(settledFrames(sink)[0]?.outcome, { answered: true, confirmed: true, value: "ignored" });
	assert.equal(manager.resolve(requestId, { answered: true, confirmed: false }), false);
});
