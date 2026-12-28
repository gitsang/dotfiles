import assert from "node:assert/strict";
import test from "node:test";
import {
	capSurfaceLines,
	createStubFooterData,
	createStubTui,
	installUiSurfaceBridge,
	renderSurfaceFactory,
	stripAnsi,
	SURFACE_RENDER_WIDTH,
	UiSurfaceTracker,
	type UiSurfaceEmitter,
	type UiSurfaceTarget,
} from "./ui-surfaces.ts";
import { MAX_SURFACE_BYTES, MAX_SURFACE_LINES, truncateUtf8, type NoticeLevel, type UiSurfaces } from "./protocol.ts";

interface RecordedEmit {
	kind: "notice" | "status" | "widget" | "header" | "footer" | "windowTitle" | "editorText";
	args: unknown[];
}

interface Recorder extends UiSurfaceEmitter {
	events: RecordedEmit[];
}

function createRecorder(): Recorder {
	const events: RecordedEmit[] = [];
	return {
		events,
		notice: (level, message) => events.push({ kind: "notice", args: [level, message] }),
		status: (key, text) => events.push({ kind: "status", args: [key, text] }),
		widget: (key, placement, lines) => events.push({ kind: "widget", args: [key, placement, lines] }),
		header: (lines) => events.push({ kind: "header", args: [lines] }),
		footer: (lines) => events.push({ kind: "footer", args: [lines] }),
		windowTitle: (title) => events.push({ kind: "windowTitle", args: [title] }),
		editorText: (text, mode) => events.push({ kind: "editorText", args: [text, mode] }),
	};
}

function createTracker(options: { live?: boolean; theme?: unknown; logger?: { warnings: string[] } } = {}): {
	tracker: UiSurfaceTracker;
	recorder: Recorder;
} {
	const recorder = createRecorder();
	const tracker = new UiSurfaceTracker({
		sessionId: "sess-ui",
		emit: recorder,
		getTheme: () => options.theme,
		...(options.logger
			? {
					logger: {
						warn: (message: string, detail?: string) => {
							options.logger?.warnings.push(detail ? `${message}: ${detail}` : message);
						},
					},
				}
			: {}),
	});
	if (options.live !== false) tracker.setLive(true);
	return { tracker, recorder };
}

const fakeTheme = {
	fg: (_role: string, text: string) => `\u001b[32m${text}\u001b[39m`,
	bg: (_role: string, text: string) => `\u001b[44m${text}\u001b[49m`,
	bold: (text: string) => `\u001b[1m${text}\u001b[22m`,
	dim: (text: string) => `\u001b[2m${text}\u001b[22m`,
};

// ---------------------------------------------------------------------------
// Text helpers / caps
// ---------------------------------------------------------------------------

test("stripAnsi removes CSI, OSC and hyperlink sequences", () => {
	assert.equal(stripAnsi("\u001b[32mgreen\u001b[0m plain"), "green plain");
	assert.equal(stripAnsi("\u001b[1;31mbold red\u001b[m"), "bold red");
	assert.equal(stripAnsi("\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007"), "link");
	assert.equal(stripAnsi("\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\"), "link");
	assert.equal(stripAnsi("no escapes"), "no escapes");
	assert.equal(stripAnsi(""), "");
});

test("capSurfaceLines strips ANSI, trims trailing blank lines and caps lines/bytes", () => {
	assert.deepEqual(capSurfaceLines(["a", "\u001b[31mb\u001b[0m", "", "   ", ""]), ["a", "b"]);
	assert.deepEqual(capSurfaceLines(["", "keep leading", ""]), ["", "keep leading"]);
	assert.deepEqual(capSurfaceLines(["  padded  "]), ["  padded  "]);
	assert.deepEqual(capSurfaceLines([]), []);

	const many = Array.from({ length: MAX_SURFACE_LINES + 50 }, (_, index) => `line-${index}`);
	const capped = capSurfaceLines(many);
	assert.equal(capped.length, MAX_SURFACE_LINES);
	assert.equal(capped[0], "line-0");
	assert.equal(capped.at(-1), `line-${MAX_SURFACE_LINES - 1}`);

	const huge = Array.from({ length: 100 }, () => "x".repeat(4096));
	const byteCapped = capSurfaceLines(huge);
	const totalBytes = byteCapped.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8") + 1, 0);
	assert.ok(totalBytes <= MAX_SURFACE_BYTES, `expected <= ${MAX_SURFACE_BYTES} bytes, got ${totalBytes}`);
	assert.ok(byteCapped.length > 0 && byteCapped.length < 100);

	// a single oversized line is truncated instead of dropped entirely
	const single = capSurfaceLines(["y".repeat(MAX_SURFACE_BYTES + 100)]);
	assert.equal(single.length, 1);
	assert.equal(Buffer.byteLength(single[0] ?? "", "utf8"), MAX_SURFACE_BYTES);
});

test("truncateUtf8 never splits a multi-byte code point", () => {
	assert.equal(truncateUtf8("hello", 10), "hello");
	assert.equal(truncateUtf8("hello world", 5), "hello");
	assert.equal(truncateUtf8("😀😀", 5), "😀"); // 4 bytes each
	assert.equal(truncateUtf8("汉字", 4), "汉"); // 3 bytes each
	assert.equal(truncateUtf8("abc", 0), "");
	assert.equal(truncateUtf8("abc", -1), "");
});

// ---------------------------------------------------------------------------
// Component factory rendering
// ---------------------------------------------------------------------------

test("renderSurfaceFactory renders with the stub tui, real theme, width 100 and disposes", () => {
	const seen: { tui: unknown; theme: unknown; width?: number }[] = [];
	let disposed = 0;
	const outcome = renderSurfaceFactory(
		(tui: unknown, theme: typeof fakeTheme) => {
			seen.push({ tui, theme });
			return {
				render(width: number) {
					seen[seen.length - 1]!.width = width;
					return [theme.fg("accent", `w=${width}`), ""];
				},
				dispose() {
					disposed += 1;
				},
			};
		},
		{ theme: fakeTheme, width: SURFACE_RENDER_WIDTH },
	);
	assert.equal(outcome.ok, true);
	assert.ok(outcome.ok);
	assert.equal(disposed, 1);
	assert.equal(seen[0]!.theme, fakeTheme);
	assert.equal(seen[0]!.width, SURFACE_RENDER_WIDTH);
	assert.equal(SURFACE_RENDER_WIDTH, 100);
	const tui = seen[0]!.tui as ReturnType<typeof createStubTui>;
	assert.equal(typeof tui.requestRender, "function");
	assert.equal(tui.terminal.columns, 100);
	assert.equal(tui.terminal.rows, 40);
	// ANSI is stripped later by capSurfaceLines; the raw render output keeps it
	assert.deepEqual(outcome.lines, ["\u001b[32mw=100\u001b[39m", ""]);
	tui.requestRender();
	assert.equal(tui.hasOverlay(), false);
	assert.equal(typeof tui.addInputListener(() => {}), "function");
});

test("renderSurfaceFactory passes a footerData shim to footer factories", () => {
	const statuses = new Map([["build", "running"]]);
	let footerData: ReturnType<typeof createStubFooterData> | undefined;
	const outcome = renderSurfaceFactory(
		(_tui: unknown, _theme: unknown, data: ReturnType<typeof createStubFooterData>) => {
			footerData = data;
			return {
				render() {
					return [`branch=${String(data.getGitBranch())} statuses=${data.getExtensionStatuses().get("build")}`];
				},
			};
		},
		{ theme: fakeTheme, footerStatuses: statuses },
	);
	assert.equal(outcome.ok, true);
	assert.deepEqual(outcome.ok && outcome.lines, ["branch=null statuses=running"]);
	assert.equal(footerData?.getAvailableProviderCount(), 0);
	assert.equal(typeof footerData?.onBranchChange(() => {}), "function");
});

test("renderSurfaceFactory falls back to a plain theme and fails soft on bad factories/components", () => {
	// missing theme: the fallback theme returns text unchanged, so rendering still works
	const plain = renderSurfaceFactory(
		(_tui: unknown, theme: { fg(role: string, text: string): string }) => ({
			render: () => [theme.fg("accent", "plain")],
		}),
		{ theme: undefined },
	);
	assert.deepEqual(plain.ok && plain.lines, ["plain"]);

	const thrown = renderSurfaceFactory(() => {
		throw new Error("factory boom");
	});
	assert.equal(thrown.ok, false);
	assert.ok(!thrown.ok && thrown.reason.includes("factory boom"));

	const notAComponent = renderSurfaceFactory(() => 42);
	assert.equal(notAComponent.ok, false);
	assert.ok(!notAComponent.ok && notAComponent.reason.includes("no component"));

	let disposedAfterRenderError = 0;
	const renderThrows = renderSurfaceFactory(() => ({
		render: () => {
			throw new Error("render boom");
		},
		dispose: () => {
			disposedAfterRenderError += 1;
		},
	}));
	assert.equal(renderThrows.ok, false);
	assert.equal(disposedAfterRenderError, 1);

	assert.equal(renderSurfaceFactory("nope").ok, false);

	let disposedAfterBadLines = 0;
	const badLines = renderSurfaceFactory(() => ({
		render: () => undefined as unknown as string[],
		dispose: () => {
			disposedAfterBadLines += 1;
		},
	}));
	assert.equal(badLines.ok, false);
	assert.equal(disposedAfterBadLines, 1);

	const disposeThrows = renderSurfaceFactory(() => ({
		render: () => ["ok"],
		dispose: () => {
			throw new Error("dispose boom");
		},
	}));
	assert.equal(disposeThrows.ok, true);
	assert.ok(disposeThrows.ok && disposeThrows.disposeError?.includes("dispose boom"));
});

// ---------------------------------------------------------------------------
// Tracker: events + state
// ---------------------------------------------------------------------------

test("tracker: notify mirrors level (default info) and caps the message", () => {
	const { tracker, recorder } = createTracker();
	tracker.handleNotify("hello", undefined);
	tracker.handleNotify("watch out", "warning");
	tracker.handleNotify("broken", "error");
	tracker.handleNotify("weird", "bogus");
	assert.deepEqual(recorder.events, [
		{ kind: "notice", args: ["info", "hello"] },
		{ kind: "notice", args: ["warning", "watch out"] },
		{ kind: "notice", args: ["error", "broken"] },
		{ kind: "notice", args: ["info", "weird"] },
	]);
	tracker.handleNotify("z".repeat(MAX_SURFACE_BYTES + 10), "info");
	const huge = recorder.events.at(-1)?.args[1] as string;
	assert.equal(Buffer.byteLength(huge, "utf8"), MAX_SURFACE_BYTES);
});

test("tracker: status tracks insertion order, clears on undefined/empty and dedupes", () => {
	const { tracker, recorder } = createTracker();
	tracker.handleSetStatus("first", "one");
	tracker.handleSetStatus("second", "two");
	tracker.handleSetStatus("first", "one"); // no change -> no event
	tracker.handleSetStatus("first", "uno");
	tracker.handleSetStatus("second", undefined);
	tracker.handleSetStatus("missing", undefined); // nothing tracked -> no event
	tracker.handleSetStatus("first", ""); // empty string clears too
	assert.deepEqual(recorder.events, [
		{ kind: "status", args: ["first", "one"] },
		{ kind: "status", args: ["second", "two"] },
		{ kind: "status", args: ["first", "uno"] },
		{ kind: "status", args: ["second", null] },
		{ kind: "status", args: ["first", null] },
	]);
	assert.deepEqual(tracker.snapshot().statuses, {});

	tracker.handleSetStatus("b", "1");
	tracker.handleSetStatus("a", "2");
	tracker.handleSetStatus("b", "3");
	// updating an existing key keeps its original insertion position
	assert.deepEqual(Object.keys(tracker.snapshot().statuses), ["b", "a"]);
	assert.deepEqual(tracker.snapshot().statuses, { b: "3", a: "2" });
});

test("tracker: widget string[] lines, placement, replacement order, dedupe and clear", () => {
	const { tracker, recorder } = createTracker();
	tracker.handleSetWidget("alpha", ["\u001b[36mline 1\u001b[0m", "line 2", "", ""], undefined);
	tracker.handleSetWidget("beta", ["below"], { placement: "belowEditor" });
	tracker.handleSetWidget("alpha", ["line 1", "line 2"]); // same lines after ANSI strip -> no event
	tracker.handleSetWidget("alpha", ["changed"], { placement: "weird" }); // invalid placement -> default
	tracker.handleSetWidget("alpha", undefined); // clear keeps known placement
	tracker.handleSetWidget("beta", undefined, { placement: "aboveEditor" }); // explicit placement on clear
	tracker.handleSetWidget("ghost", undefined); // unknown key -> no event
	tracker.handleSetWidget("", ["ignored"]);

	assert.deepEqual(recorder.events, [
		{ kind: "widget", args: ["alpha", "aboveEditor", ["line 1", "line 2"]] },
		{ kind: "widget", args: ["beta", "belowEditor", ["below"]] },
		{ kind: "widget", args: ["alpha", "aboveEditor", ["changed"]] },
		{ kind: "widget", args: ["alpha", "aboveEditor", null] },
		{ kind: "widget", args: ["beta", "aboveEditor", null] },
	]);
	assert.deepEqual(tracker.snapshot().widgets, []);

	// insertion/set order is preserved and re-setting keeps the position
	tracker.handleSetWidget("one", ["1"]);
	tracker.handleSetWidget("two", ["2"], { placement: "belowEditor" });
	tracker.handleSetWidget("one", ["1b"]);
	assert.deepEqual(tracker.snapshot().widgets, [
		{ key: "one", placement: "aboveEditor", lines: ["1b"] },
		{ key: "two", placement: "belowEditor", lines: ["2"] },
	]);
});

test("tracker: widget component factories render ANSI-stripped lines and failing factories are skipped", () => {
	const warnings: string[] = [];
	const { tracker, recorder } = createTracker({ theme: fakeTheme, logger: { warnings } });
	let renders = 0;
	tracker.handleSetWidget("spinner", (_tui: unknown, theme: typeof fakeTheme) => ({
		render(width: number) {
			renders += 1;
			return [theme.fg("accent", `working (${width})`), "", "   "];
		},
	}));
	assert.equal(renders, 1);
	assert.deepEqual(recorder.events, [
		{ kind: "widget", args: ["spinner", "aboveEditor", ["working (100)"]] },
	]);

	// throwing factory: warn + skip (state unchanged, no event)
	tracker.handleSetWidget("broken", () => {
		throw new Error("kaboom");
	});
	assert.equal(recorder.events.length, 1);
	assert.ok(warnings.some((line) => line.includes("failed to render widget component") && line.includes("kaboom")));
	assert.deepEqual(tracker.snapshot().widgets, [
		{ key: "spinner", placement: "aboveEditor", lines: ["working (100)"] },
	]);

	// unsupported content type: warn + skip
	tracker.handleSetWidget("weird", 42 as unknown as string[]);
	assert.equal(recorder.events.length, 1);
	assert.ok(warnings.some((line) => line.includes("unsupported setWidget content")));
});

test("tracker: header/footer factories, clear and dedupe", () => {
	const warnings: string[] = [];
	const { tracker, recorder } = createTracker({ theme: fakeTheme, logger: { warnings } });

	tracker.handleSetStatus("build", "running");
	tracker.handleSetHeader((_tui: unknown, theme: typeof fakeTheme) => ({
		render: () => [theme.fg("accent", "HEADER"), ""],
	}));
	assert.deepEqual(recorder.events.at(-1), { kind: "header", args: [["HEADER"]] });
	assert.deepEqual(tracker.snapshot().header, ["HEADER"]);

	// same lines again -> no event
	tracker.handleSetHeader((_tui: unknown, theme: typeof fakeTheme) => ({
		render: () => [theme.fg("accent", "HEADER")],
	}));
	assert.equal(recorder.events.filter((event) => event.kind === "header").length, 1);

	tracker.handleSetFooter((tui: ReturnType<typeof createStubTui>, theme: typeof fakeTheme, data: ReturnType<typeof createStubFooterData>) => {
		const off = data.onBranchChange(() => tui.requestRender());
		return {
			render: () => [theme.dim(`status:${data.getExtensionStatuses().get("build") ?? "-"}`)],
			dispose: off,
		};
	});
	assert.deepEqual(recorder.events.at(-1), { kind: "footer", args: [["status:running"]] });
	assert.deepEqual(tracker.snapshot().footer, ["status:running"]);

	tracker.handleSetHeader(undefined);
	assert.deepEqual(recorder.events.at(-1), { kind: "header", args: [null] });
	assert.equal(tracker.snapshot().header, null);
	tracker.handleSetHeader(undefined); // already cleared -> no event
	assert.equal(recorder.events.filter((event) => event.kind === "header").length, 2);
	tracker.handleSetFooter(undefined);
	assert.deepEqual(recorder.events.at(-1), { kind: "footer", args: [null] });
	assert.equal(tracker.snapshot().footer, null);

	// broken factories are logged and never clear/alter existing state
	tracker.handleSetHeader(() => {
		throw new Error("header boom");
	});
	assert.deepEqual(tracker.snapshot().header, null);
	assert.ok(warnings.some((line) => line.includes("failed to render header component")));
	tracker.handleSetFooter(() => {
		throw new Error("footer boom");
	});
	assert.deepEqual(tracker.snapshot().footer, null);
	assert.ok(warnings.some((line) => line.includes("failed to render footer component")));
});

test("tracker: setTitle and editor text events (not persisted in snapshot)", () => {
	const { tracker, recorder } = createTracker();
	tracker.handleSetTitle("pi - demo");
	tracker.handleSetTitle("pi - demo"); // dedupe
	tracker.handleSetTitle("pi - other");
	tracker.handleEditorText("draft", "set");
	tracker.handleEditorText(" more", "append");
	assert.deepEqual(recorder.events, [
		{ kind: "windowTitle", args: ["pi - demo"] },
		{ kind: "windowTitle", args: ["pi - other"] },
		{ kind: "editorText", args: ["draft", "set"] },
		{ kind: "editorText", args: [" more", "append"] },
	]);
	const snapshot = tracker.snapshot();
	assert.equal(snapshot.windowTitle, "pi - other");
	assert.deepEqual(Object.keys(snapshot).sort(), ["footer", "header", "statuses", "widgets", "windowTitle"]);
});

test("tracker: while not live, state is tracked but no events are emitted (snapshot carries it)", () => {
	const { tracker, recorder } = createTracker({ live: false, theme: fakeTheme });
	tracker.handleNotify("quiet", "info");
	tracker.handleSetStatus("pi-web", "web ●");
	tracker.handleSetWidget("todo", ["a"]);
	tracker.handleSetHeader(() => ({ render: () => ["H"] }));
	tracker.handleSetFooter(() => ({ render: () => ["F"] }));
	tracker.handleSetTitle("pi - x");
	tracker.handleEditorText("draft", "set");
	assert.equal(recorder.events.length, 0);

	const snapshot: UiSurfaces = tracker.snapshot();
	assert.deepEqual(snapshot, {
		statuses: { "pi-web": "web ●" },
		widgets: [{ key: "todo", placement: "aboveEditor", lines: ["a"] }],
		header: ["H"],
		footer: ["F"],
		windowTitle: "pi - x",
	});

	tracker.setLive(true);
	assert.equal(recorder.events.length, 0, "going live does not replay buffered events");
	tracker.handleSetTitle("pi - y");
	assert.deepEqual(recorder.events, [{ kind: "windowTitle", args: ["pi - y"] }]);

	tracker.setLive(false);
	tracker.handleNotify("offline", "info");
	assert.equal(recorder.events.length, 1);
});

test("tracker: emitter failures are logged, never thrown", () => {
	const warnings: string[] = [];
	const tracker = new UiSurfaceTracker({
		sessionId: "sess-ui",
		emit: {
			...createRecorder(),
			notice: () => {
				throw new Error("sink down");
			},
		},
		logger: {
			warn: (message: string, detail?: string) => {
				warnings.push(detail ? `${message}: ${detail}` : message);
			},
		},
	});
	tracker.setLive(true);
	assert.doesNotThrow(() => tracker.handleNotify("hi", "info"));
	assert.ok(warnings.some((line) => line.includes("ui surface emit failed") && line.includes("sink down")));
});

// ---------------------------------------------------------------------------
// ctx.ui wrapping
// ---------------------------------------------------------------------------

interface FakeSurfaceUi {
	notifyCalls: { message: unknown; type: unknown }[];
	statusCalls: { key: unknown; text: unknown }[];
	widgetCalls: { key: unknown; content: unknown; options: unknown }[];
	headerCalls: unknown[];
	footerCalls: unknown[];
	titleCalls: unknown[];
	editorTextCalls: unknown[];
	pasteCalls: unknown[];
}

function createFakeSurfaceUi(): { ui: UiSurfaceTarget; calls: FakeSurfaceUi } {
	const calls: FakeSurfaceUi = {
		notifyCalls: [],
		statusCalls: [],
		widgetCalls: [],
		headerCalls: [],
		footerCalls: [],
		titleCalls: [],
		editorTextCalls: [],
		pasteCalls: [],
	};
	const ui: UiSurfaceTarget = {
		notify(message, type) {
			calls.notifyCalls.push({ message, type });
		},
		setStatus(key, text) {
			calls.statusCalls.push({ key, text });
		},
		setWidget(key, content, options) {
			calls.widgetCalls.push({ key, content, options });
		},
		setHeader(factory) {
			calls.headerCalls.push(factory);
		},
		setFooter(factory) {
			calls.footerCalls.push(factory);
		},
		setTitle(title) {
			calls.titleCalls.push(title);
		},
		setEditorText(text) {
			calls.editorTextCalls.push(text);
		},
		pasteToEditor(text) {
			calls.pasteCalls.push(text);
		},
	};
	return { ui, calls };
}

test("installUiSurfaceBridge: originals run first, events follow, restore puts originals back", () => {
	const { ui, calls } = createFakeSurfaceUi();
	const originals = {
		notify: ui.notify,
		setStatus: ui.setStatus,
		setWidget: ui.setWidget,
		setHeader: ui.setHeader,
		setFooter: ui.setFooter,
		setTitle: ui.setTitle,
		setEditorText: ui.setEditorText,
		pasteToEditor: ui.pasteToEditor,
	};
	const { tracker, recorder } = createTracker({ theme: fakeTheme });
	const restore = installUiSurfaceBridge(ui, { tracker });
	assert.ok(restore);
	for (const key of Object.keys(originals) as (keyof typeof originals)[]) {
		assert.notEqual(ui[key], originals[key], `${key} should be wrapped`);
	}

	ui.notify!("careful", "warning");
	ui.setStatus!("build", "running");
	ui.setWidget!("todo", ["- a"]);
	ui.setWidget!("todo", undefined, { placement: "belowEditor" });
	ui.setHeader!(() => ({ render: () => ["H"] }));
	ui.setFooter!(() => ({ render: () => ["F"] }));
	ui.setTitle!("pi - demo");
	ui.setEditorText!("draft");
	ui.pasteToEditor!(" more");

	// originals saw every call with the original arguments
	assert.deepEqual(calls.notifyCalls, [{ message: "careful", type: "warning" }]);
	assert.deepEqual(calls.statusCalls, [{ key: "build", text: "running" }]);
	assert.equal(calls.widgetCalls.length, 2);
	assert.equal(calls.widgetCalls[1]?.options && (calls.widgetCalls[1]?.options as { placement?: string }).placement, "belowEditor");
	assert.equal(calls.headerCalls.length, 1);
	assert.equal(calls.footerCalls.length, 1);
	assert.deepEqual(calls.titleCalls, ["pi - demo"]);
	assert.deepEqual(calls.editorTextCalls, ["draft"]);
	assert.deepEqual(calls.pasteCalls, [" more"]);

	assert.deepEqual(
		recorder.events.map((event) => event.kind),
		["notice", "status", "widget", "widget", "header", "footer", "windowTitle", "editorText", "editorText"],
	);
	assert.deepEqual(recorder.events.at(-1), { kind: "editorText", args: [" more", "append"] });

	restore!();
	for (const key of Object.keys(originals) as (keyof typeof originals)[]) {
		assert.equal(ui[key], originals[key], `${key} should be restored`);
	}
	// after restore nothing is observed anymore
	const before = recorder.events.length;
	ui.notify!("after restore", "info");
	assert.equal(calls.notifyCalls.length, 2, "original still works after restore");
	assert.equal(recorder.events.length, before);
});

test("installUiSurfaceBridge: installing twice restores the previous wrappers first (no stacking)", () => {
	const { ui } = createFakeSurfaceUi();
	const originalNotify = ui.notify;
	const originalStatus = ui.setStatus;

	const first = createTracker();
	const restore1 = installUiSurfaceBridge(ui, { tracker: first.tracker });
	const firstWrapper = ui.notify;
	assert.ok(restore1);
	assert.notEqual(firstWrapper, originalNotify);

	const second = createTracker();
	const restore2 = installUiSurfaceBridge(ui, { tracker: second.tracker });
	const secondWrapper = ui.notify;
	assert.ok(restore2);
	assert.notEqual(secondWrapper, firstWrapper);

	// one call reaches the original once and only the active tracker
	ui.notify!("once", "info");
	assert.deepEqual(second.recorder.events, [{ kind: "notice", args: ["info", "once"] }]);
	assert.equal(first.recorder.events.length, 0);

	// the stale first restore (or another instance's shutdown) must not clobber the second install
	restore1!();
	assert.equal(ui.notify, secondWrapper);
	ui.notify!("twice", "info");
	assert.equal(second.recorder.events.length, 2);

	restore2!();
	assert.equal(ui.notify, originalNotify);
	assert.equal(ui.setStatus, originalStatus);
});

test("installUiSurfaceBridge: tolerates missing methods and returns null when none exist", () => {
	const { tracker, recorder } = createTracker();
	const partial: UiSurfaceTarget = {
		notify() {},
		setStatus() {},
	};
	const restore = installUiSurfaceBridge(partial, { tracker });
	assert.ok(restore);
	assert.notEqual(partial.notify, undefined);
	partial.notify!("hello");
	partial.setStatus!("k", "v");
	assert.equal(recorder.events.length, 2);
	restore!();
	assert.equal(Object.keys(partial).length, 2, "no stray methods added");

	assert.equal(installUiSurfaceBridge({}, { tracker }), null);
	assert.equal(installUiSurfaceBridge({
		// only a non-function property present: nothing to wrap
		notify: "nope" as unknown as () => void,
	}, { tracker }), null);
});

test("installUiSurfaceBridge: wrapper bodies never throw into the plugin", () => {
	const { ui } = createFakeSurfaceUi();
	const warnings: string[] = [];
	const { tracker, recorder } = createTracker({ theme: fakeTheme });
	// original throws: swallowed, logged, and the surface is not tracked
	ui.setTitle = () => {
		throw new Error("title failed");
	};
	const restore = installUiSurfaceBridge(ui, {
		tracker,
		warn: (message, detail) => warnings.push(detail ? `${message}: ${detail}` : message),
	});
	assert.ok(restore);
	assert.doesNotThrow(() => ui.setTitle!("boom"));
	assert.ok(warnings.some((line) => line.includes("ctx.ui.setTitle failed") && line.includes("title failed")));
	assert.equal(recorder.events.length, 0);
	assert.equal(tracker.snapshot().windowTitle, null);

	// original succeeds, tracker throws: swallowed and logged
	const throwingTracker = new UiSurfaceTracker({
		sessionId: "sess-ui",
		emit: {
			...createRecorder(),
			status: () => {
				throw new Error("emit exploded");
			},
		},
		logger: {
			warn: (message: string, detail?: string) => {
				warnings.push(detail ? `${message}: ${detail}` : message);
			},
		},
	});
	throwingTracker.setLive(true);
	const restoreB = installUiSurfaceBridge(ui, { tracker: throwingTracker });
	assert.ok(restoreB);
	assert.doesNotThrow(() => ui.setStatus!("k", "v"));
	assert.ok(warnings.length > 0);
	restore!();
	restoreB!();
});
