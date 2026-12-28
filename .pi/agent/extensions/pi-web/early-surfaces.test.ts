import assert from "node:assert/strict";
import test from "node:test";
import {
	EARLY_SURFACES_SYMBOL,
	hasInstalledSurfaceBridge,
	installUiSurfaceBridge,
	takeEarlySurfaces,
	UiSurfaceTracker,
} from "./ui-surfaces.ts";

const NOOP_EMIT = {
	notice: () => {},
	status: () => {},
	widget: () => {},
	header: () => {},
	footer: () => {},
	windowTitle: () => {},
	editorText: () => {},
};

function makeUi() {
	const calls: string[] = [];
	const ui = {
		setFooter: (_factory?: unknown) => calls.push("footer"),
		setHeader: (_factory?: unknown) => calls.push("header"),
		setWidget: (_key: string, _content?: unknown, _opts?: unknown) => calls.push("widget"),
		setStatus: (_key: string, _text?: string) => calls.push("status"),
		setTitle: (_title: string) => calls.push("title"),
	};
	return { ui, calls };
}

test("early surfaces recorded by the preload are taken over and seeded into the main tracker", () => {
	const { ui, calls } = makeUi();
	const early = new UiSurfaceTracker({ sessionId: "early", emit: NOOP_EMIT });
	const restoreEarly = installUiSurfaceBridge(ui, { tracker: early });
	assert.ok(restoreEarly);
	assert.equal(hasInstalledSurfaceBridge(ui), true);

	ui.setFooter(() => ({ render: () => ["footer-line"] }));
	ui.setHeader(() => ({ render: () => ["header-line"] }));
	ui.setStatus("svc", "high");
	ui.setWidget("w1", ["widget-line"], { placement: "belowEditor" });
	ui.setTitle("pi - test");
	assert.deepEqual(calls, ["footer", "header", "status", "widget", "title"]);

	const holder = globalThis as unknown as Record<symbol, unknown>;
	holder[EARLY_SURFACES_SYMBOL] = { ui, tracker: early, restore: restoreEarly };

	const surfaces = takeEarlySurfaces(ui);
	assert.ok(surfaces);
	assert.equal(takeEarlySurfaces(ui), null, "handoff is consumed once");
	assert.deepEqual(surfaces, {
		statuses: { svc: "high" },
		widgets: [{ key: "w1", placement: "belowEditor", lines: ["widget-line"] }],
		header: ["header-line"],
		footer: ["footer-line"],
		windowTitle: "pi - test",
	});

	const main = new UiSurfaceTracker({ sessionId: "main", emit: NOOP_EMIT });
	main.seed(surfaces);
	assert.deepEqual(main.snapshot(), surfaces);

	// Main bridge replaces the preload wrapper; the original methods still run once.
	const restoreMain = installUiSurfaceBridge(ui, { tracker: main });
	assert.ok(restoreMain);
	calls.length = 0;
	ui.setStatus("svc", "low");
	assert.deepEqual(calls, ["status"]);
	assert.equal(main.snapshot().statuses.svc, "low");
	restoreMain?.();
});
