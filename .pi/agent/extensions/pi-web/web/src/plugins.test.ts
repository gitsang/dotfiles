import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  DECLARED_SLOTS,
  EMPTY_SNAPSHOT,
  DEFAULT_SLOT_ORDER,
  getSnapshot,
  isDeclaredSlot,
  register,
  reset,
  selectContributions,
  subscribe,
} from "./plugins/registry.ts";
import { resolveAgentSession, sessionNotFoundMessage } from "./plugins/session.ts";
import {
  MAIN_VIEW_BACK_CLASS,
  MAIN_VIEW_BACK_LABEL,
  MAIN_VIEW_BODY_CLASS,
  MAIN_VIEW_CLASS,
  MAIN_VIEW_HEADER_CLASS,
  MAIN_VIEW_TITLE_CLASS,
  resolveActiveMainView,
  toggleMainViewId,
} from "./plugins/mainView.ts";
import type { SessionSummary } from "./types.ts";

function summary(id: string, pid?: number): SessionSummary {
  return {
    id,
    sessionFile: null,
    cwd: "/tmp",
    title: id,
    project: "tmp",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    messageCount: 1,
    source: "live",
    live: true,
    state: "idle",
    owner: null,
    model: null,
    thinkingLevel: null,
    contextUsage: null,
    ...(pid === undefined ? {} : { pid }),
  };
}

function withWarnings<T>(run: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    return { result: run(), warnings };
  } finally {
    console.warn = original;
  }
}

const A = () => null;
const B = () => null;
const C = () => null;

beforeEach(() => {
  reset();
});

test("declared slots: main, sidebar.actions, sidebar.left, sidebar.right, composer.status", () => {
  assert.deepEqual(
    [...DECLARED_SLOTS],
    ["main", "sidebar.actions", "sidebar.left", "sidebar.right", "composer.status"],
  );
  for (const slot of ["main", "sidebar.actions", "sidebar.left", "sidebar.right", "composer.status"]) {
    assert.equal(isDeclaredSlot(slot), true, slot);
  }
  assert.equal(isDeclaredSlot("unknown.slot"), false);
  assert.equal(isDeclaredSlot("statusbar"), false);
});

test("main slot: contributions register, toggle open/closed and switch between plugins", () => {
  // two plugins contribute a main view each
  const disposeBoard = register("main", { id: "pi-panel.kanban", order: 50, title: "Kanban" }, A);
  const disposeOther = register("main", { id: "other.view", order: 50, title: "Other" }, B);
  const snapshot = getSnapshot("main");
  assert.deepEqual(
    snapshot.map((entry) => entry.id),
    ["other.view", "pi-panel.kanban"],
  );
  // the host renders exactly one main view at a time (`only`)
  assert.deepEqual(
    selectContributions(snapshot, "pi-panel.kanban").map((entry) => entry.id),
    ["pi-panel.kanban"],
  );
  assert.deepEqual(selectContributions(snapshot, "missing"), []);

  // activation: nothing requested → the session window is shown
  assert.equal(resolveActiveMainView(null, snapshot), null);
  assert.equal(resolveActiveMainView("pi-panel.kanban", snapshot), "pi-panel.kanban");
  // a plugin that is not (or no longer) registered never takes over the window
  assert.equal(resolveActiveMainView("gone.view", snapshot), null);

  // host.view.toggle(id): open, then close on the second click
  const opened = toggleMainViewId(resolveActiveMainView(null, snapshot), "pi-panel.kanban");
  assert.equal(opened, "pi-panel.kanban");
  assert.equal(toggleMainViewId(opened, "pi-panel.kanban"), null);
  // ... and it switches straight to the other plugin's view
  assert.equal(toggleMainViewId(opened, "other.view"), "other.view");

  // disposing a contribution drops its takeover immediately
  disposeBoard();
  assert.equal(resolveActiveMainView("pi-panel.kanban", getSnapshot("main")), null);
  disposeOther();
  assert.equal(resolveActiveMainView("other.view", getSnapshot("main")), null);
});

test("main view chrome: class names and full-width layout contract with the stylesheet", () => {
  assert.equal(MAIN_VIEW_CLASS, "main-view");
  assert.equal(MAIN_VIEW_HEADER_CLASS, "main-view-header");
  assert.equal(MAIN_VIEW_TITLE_CLASS, "main-view-title");
  assert.equal(MAIN_VIEW_BODY_CLASS, "main-view-body");
  assert.equal(MAIN_VIEW_BACK_CLASS, "main-view-back");
  assert.equal(MAIN_VIEW_BACK_LABEL, "Back to session");

  // Phase 2a: the chrome is Tailwind + shadcn; the `MAIN_VIEW_*_CLASS` names stay
  // on the elements as the documented plugin hook (`PIWEB_PLUGIN_SPEC.md`).
  const mainView = readFileSync(new URL("./components/MainView.tsx", import.meta.url), "utf8");
  // the takeover fills the main area (full width, flex column, no dock math)
  assert.match(
    mainView,
    /className=\{`\$\{MAIN_VIEW_CLASS\} flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-background`\}/,
    "main view fills the main area",
  );
  assert.match(mainView, /className=\{`\$\{MAIN_VIEW_BODY_CLASS\} flex min-h-0 min-w-0 flex-1 flex-col overflow-auto`\}/);
  for (const constant of [
    "MAIN_VIEW_HEADER_CLASS",
    "MAIN_VIEW_TITLE_CLASS",
    "MAIN_VIEW_BACK_CLASS",
  ]) {
    assert.ok(mainView.includes(`\${${constant}}`), `MainView must keep the ${constant} hook on its element`);
  }

  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // The hand-written main-view component rules are gone; what stays is the
  // narrow-layout geometry + safe-area hooks and the plugin-slot fill rule.
  assert.doesNotMatch(clean, /\.main-view \{[^}]*width: 100%/, ".main-view desktop box moved to Tailwind");
  assert.doesNotMatch(clean, /\.main-view \{[^}]*flex: 1 1 auto/, ".main-view desktop flex moved to Tailwind");
  assert.doesNotMatch(clean, /\.main-view-header \{[^}]*padding: 9px 14px/, ".main-view-header desktop box moved to Tailwind");
  assert.doesNotMatch(clean, /\.main-view-body \{[^}]*flex: 1 1 auto/, ".main-view-body desktop box moved to Tailwind");
  for (const cls of [MAIN_VIEW_TITLE_CLASS, MAIN_VIEW_BACK_CLASS]) {
    assert.doesNotMatch(clean, new RegExp(`\\.${cls}\\s*\\{`), `.${cls} rules moved to Tailwind`);
  }
  assert.match(clean, /\.main-view-body > \.plugin-slot\s*\{[^}]*flex:\s*1 1 auto;/, "plugin fills the body");
  // narrow screens (≤820px) keep the same full-bleed chrome, just tighter padding
  const narrow = clean.slice(clean.indexOf("@media (max-width: 820px)"));
  assert.match(narrow, /\.main-view-header \{[^}]*padding: 8px 10px;/);
  // the takeover replaces the shell header AND the composer: its chrome bar takes
  // the same top inset as `.main-header` and its body the home-bar inset
  const safeArea = css.slice(css.indexOf("Safe-area insets"));
  assert.match(safeArea, /\.main-header \{\s*padding-top: calc\(8px \+ env\(safe-area-inset-top, 0px\)\);/);
  assert.match(safeArea, /\.main-view-header \{\s*padding-top: calc\(8px \+ env\(safe-area-inset-top, 0px\)\);/);
  assert.match(safeArea, /\.main-view-body \{\s*padding-bottom: env\(safe-area-inset-bottom, 0px\);/);
});

test("main view a11y: focus moves into the takeover and back to the opener (source contract)", () => {
  // This package has no DOM test runner, so the focus handover is pinned on the
  // source: `MainView` focuses the host-owned Back button on mount (unless the
  // contribution already focused something inside) and labels it, and `App`
  // remembers the launcher button to hand focus back to when the main view closes.
  const mainView = readFileSync(new URL("./components/MainView.tsx", import.meta.url), "utf8");
  assert.match(mainView, /aria-label=\{MAIN_VIEW_BACK_LABEL\}/);
  assert.match(mainView, /backRef\.current\?\.focus\(\)/);
  assert.match(mainView, /root\.contains\(active\)\) return;/);

  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /rememberMainViewOpener\(\)/);
  assert.match(app, /mainViewOpenerRef\.current = null;/);
  assert.match(app, /if \(active !== null && active !== document\.body\) return;/);
});

test("401 reset: App.tsx drops the main-view request and the dock panel with the session state", () => {
  // No DOM runner here either: the regression is pinned on the source. `401 →
  // login` unloads the plugins, so the ids resolve to `null` right away — but
  // the plugins register again after the next login, and a stale id would pop
  // the previous main view / dock panel back open without anyone clicking it.
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const start = app.indexOf("api.setUnauthorizedHandler(");
  const end = app.indexOf("api.setUnauthorizedHandler(null)", start);
  assert.ok(start >= 0 && end > start, "the unauthorized handler is registered and cleared in one effect");
  const handler = app.slice(start, end);
  assert.match(handler, /unloadPlugins\(\)/);
  assert.match(handler, /setSessions\(\[\]\)/);
  assert.match(handler, /setMainViewId\(null\)/);
  assert.match(handler, /setRightPanelId\(null\)/);
});

test("host bridge: plugins can open the host's Import and Start CLI dialogs (`host.openImport` / `host.openStartCli`)", () => {
  // No DOM runner here either: the bridge is pinned on the source. The sidebar
  // facet's header carries the two buttons (`pi-panel:sidebar`), so the plugin
  // API has to expose the host dialogs it opens them with — `PluginHostActions`
  // (ctx.host), `HostSlotProps` (slot `host` prop) and the App/runtime wiring
  // behind them.
  const types = readFileSync(new URL("./plugins/types.ts", import.meta.url), "utf8");
  const actions = /export interface PluginHostActions \{([\s\S]*?)\n\}/.exec(types)?.[1] ?? "";
  assert.match(actions, /openImport\(\): void;/, "PluginHostActions must expose openImport");
  assert.match(actions, /openStartCli\(\): void;/, "PluginHostActions must expose openStartCli");
  const slotProps = /export interface HostSlotProps \{([\s\S]*?)\n\}/.exec(types)?.[1] ?? "";
  assert.match(slotProps, /openImport\(\): void;/, "HostSlotProps must expose openImport");
  assert.match(slotProps, /openStartCli\(\): void;/, "HostSlotProps must expose openStartCli");

  // runtime: the module-level actions carry both, the per-plugin `ctx.host`
  // bridge forwards them, and the fallback plugin (a slot rendered without a
  // plugin context) does too.
  const runtime = readFileSync(new URL("./plugins/runtime.tsx", import.meta.url), "utf8");
  const hostActions = /export interface HostActions \{([\s\S]*?)\n\}/.exec(runtime)?.[1] ?? "";
  assert.match(hostActions, /openImport\(\): void;/);
  assert.match(hostActions, /openStartCli\(\): void;/);
  assert.match(runtime, /hostActions\.openImport\(\);/);
  assert.match(runtime, /hostActions\.openStartCli\(\);/);
  const slot = readFileSync(new URL("./plugins/Slot.tsx", import.meta.url), "utf8");
  const fallback = /function fallbackPlugin\([\s\S]*?\n\}/.exec(slot)?.[0] ?? "";
  assert.match(fallback, /openImport: host\.openImport,/);
  assert.match(fallback, /openStartCli: host\.openStartCli,/);

  // App: the two dialog openers are registered with the bridge, ride on every
  // slot host, and reach the sidebar column (which builds its own slot host).
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const registered = /setHostActions\(\{([\s\S]*?)\}\)/.exec(app)?.[1] ?? "";
  assert.match(registered, /openImport: openImportDialog,/);
  assert.match(registered, /openStartCli: handleOpenStartCli,/);
  const appSlotHost = /const slotHost = useMemo<HostSlotProps>\(([\s\S]*?)\n  \);/.exec(app)?.[1] ?? "";
  assert.match(appSlotHost, /openImport: openImportDialog,/);
  assert.match(appSlotHost, /openStartCli: handleOpenStartCli,/);
  assert.match(app, /<Sidebar\b[\s\S]*?onImport=\{openImportDialog\}[\s\S]*?onStartCli=\{handleOpenStartCli\}/);
  // `handleOpenStartCli` must be declared before the effect that registers it
  // (a `const` in a dependency array is a TDZ read at render time).
  assert.ok(
    app.indexOf("const handleOpenStartCli = useCallback(") < app.indexOf("setHostActions({"),
    "the setHostActions effect must sit below handleOpenStartCli",
  );

  const sidebar = readFileSync(new URL("./components/Sidebar.tsx", import.meta.url), "utf8");
  const sidebarHost = /const slotHost = useMemo<HostSlotProps>\(([\s\S]*?)\n  \);/.exec(sidebar)?.[1] ?? "";
  assert.match(sidebarHost, /openImport: onImport,/);
  assert.match(sidebarHost, /openStartCli: onStartCli,/);
  // the host's own Import / Start CLI buttons stay where they were (the main
  // header) — this only adds a second entry point inside the sidebar plugin
  const header = readFileSync(new URL("./components/Header.tsx", import.meta.url), "utf8");
  assert.match(header, /label="Import session"/);
  assert.match(header, /label="Start CLI"/);
});

test("useSlotSnapshot/selectContributions: `main` narrows to one id, the rest keep every contribution", () => {
  register("main", { id: "a" }, A);
  register("main", { id: "b" }, B);
  const snapshot = getSnapshot("main");
  assert.equal(snapshot.length, 2);
  // `only` filter is the same helper the dock uses; an unregistered id shows nothing
  assert.equal(selectContributions(snapshot, "a").length, 1);
  assert.equal(selectContributions(snapshot, undefined).length, 2);
  // the same id in a DIFFERENT slot is a separate contribution
  register("sidebar.right", { id: "a" }, C);
  assert.equal(selectContributions(getSnapshot("sidebar.right"), "a").length, 1);
  assert.equal(selectContributions(getSnapshot("main"), "a")[0].component, A);
});

test("contributions can register into the new sidebar.actions and sidebar.right slots", () => {
  register("sidebar.actions", { id: "a", order: 10 }, A);
  register("sidebar.right", { id: "panel", order: 10, title: "  Kanban  " }, B);
  assert.deepEqual(
    getSnapshot("sidebar.actions").map((entry) => entry.id),
    ["a"],
  );
  const panel = getSnapshot("sidebar.right");
  assert.equal(panel.length, 1);
  assert.equal(panel[0].id, "panel");
  // `title` is trimmed and only kept when non-empty; it is the dock header text.
  assert.equal(panel[0].title, "Kanban");
  register("sidebar.right", { id: "untitled", title: "   " }, C);
  assert.equal(getSnapshot("sidebar.right").find((entry) => entry.id === "untitled")?.title, undefined);
});

test("selectContributions: no `only` keeps every contribution, `only` picks one id", () => {
  const disposeA = register("sidebar.right", { id: "board", order: 10 }, A);
  register("sidebar.right", { id: "other", order: 20 }, B);
  const snapshot = getSnapshot("sidebar.right");
  // Unfiltered (composer.status, sidebar.left, ...) is reference-identical.
  assert.equal(selectContributions(snapshot), snapshot);
  assert.deepEqual(
    selectContributions(snapshot, "other").map((entry) => entry.id),
    ["other"],
  );
  assert.equal(selectContributions(snapshot, "board")[0].component, A);
  // An id that is not registered renders nothing (the dock panel stays closed).
  assert.deepEqual(selectContributions(snapshot, "missing"), []);
  disposeA();
  assert.deepEqual(selectContributions(getSnapshot("sidebar.right"), "board"), []);
});

test("register adds a contribution with default order and stable snapshot", () => {
  const dispose = register("sidebar.left", { id: "b" }, B);
  const snapshot = getSnapshot("sidebar.left");
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].id, "b");
  assert.equal(snapshot[0].order, DEFAULT_SLOT_ORDER);
  assert.equal(snapshot[0].component, B);
  assert.equal(getSnapshot("sidebar.left"), snapshot);
  dispose();
  assert.deepEqual(getSnapshot("sidebar.left"), []);
});

test("contributions sort by ascending order then id", () => {
  register("sidebar.left", { id: "late" }, C);
  register("sidebar.left", { id: "z-early", order: 10 }, B);
  register("sidebar.left", { id: "a-early", order: 10 }, A);
  const ids = getSnapshot("sidebar.left").map((entry) => entry.id);
  assert.deepEqual(ids, ["a-early", "z-early", "late"]);
});

test("dispose removes only its contribution and is idempotent", () => {
  const disposeA = register("sidebar.left", { id: "a", order: 1 }, A);
  register("sidebar.left", { id: "b", order: 2 }, B);
  disposeA();
  disposeA();
  assert.deepEqual(
    getSnapshot("sidebar.left").map((entry) => entry.id),
    ["b"],
  );
});

test("undeclared slot registrations are ignored with a warning", () => {
  const { result: dispose, warnings } = withWarnings(() => register("unknown.slot", { id: "x" }, A));
  assert.equal(typeof dispose, "function");
  assert.equal(getSnapshot("unknown.slot"), EMPTY_SNAPSHOT);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /undeclared slot "unknown\.slot"/);
  // No-op disposer must not throw.
  dispose();
});

test("duplicate ids in the same slot are ignored with a warning", () => {
  register("sidebar.left", { id: "dup", order: 1 }, A);
  const { result: disposeDup, warnings } = withWarnings(() => register("sidebar.left", { id: "dup", order: 2 }, B));
  const snapshot = getSnapshot("sidebar.left");
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].component, A);
  assert.equal(snapshot[0].order, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /duplicate slot registration "dup"/);
  disposeDup();
  // The original registration stays intact.
  assert.equal(getSnapshot("sidebar.left").length, 1);
});

test("empty id is ignored with a warning", () => {
  const { result: dispose, warnings } = withWarnings(() => register("sidebar.left", { id: "  " }, A));
  assert.equal(getSnapshot("sidebar.left").length, 0);
  assert.equal(warnings.length, 1);
  dispose();
});

test("snapshot changes reference on mutation and stays stable otherwise", () => {
  const empty = getSnapshot("sidebar.left");
  assert.equal(empty, EMPTY_SNAPSHOT);
  const dispose = register("sidebar.left", { id: "a" }, A);
  const first = getSnapshot("sidebar.left");
  assert.notEqual(first, empty);
  assert.equal(getSnapshot("sidebar.left"), first);
  dispose();
  assert.equal(getSnapshot("sidebar.left"), EMPTY_SNAPSHOT);
});

test("subscribe notifies on register/dispose and unsubscribes cleanly", () => {
  let calls = 0;
  const unsubscribe = subscribe(() => {
    calls += 1;
  });
  const dispose = register("sidebar.left", { id: "a" }, A);
  assert.equal(calls, 1);
  dispose();
  assert.equal(calls, 2);
  unsubscribe();
  register("sidebar.left", { id: "b" }, B);
  assert.equal(calls, 2);
});

test("reset clears contributions", () => {
  register("sidebar.left", { id: "a" }, A);
  register("sidebar.left", { id: "b" }, B);
  reset();
  assert.equal(getSnapshot("sidebar.left"), EMPTY_SNAPSHOT);
  // Slot is usable again after reset.
  register("sidebar.left", { id: "b" }, C);
  assert.equal(getSnapshot("sidebar.left").length, 1);
});

test("resolveAgentSession returns a cached hit without refreshing", async () => {
  let refreshes = 0;
  const sessions = [summary("sess-1", 4242)];
  const byId = await resolveAgentSession(sessions, "sess-1", async () => {
    refreshes += 1;
    return sessions;
  });
  assert.equal(byId?.id, "sess-1");
  // pid lookups hit the same cached list (session.id / String(pid)).
  const byPid = await resolveAgentSession(sessions, "4242", async () => {
    refreshes += 1;
    return sessions;
  });
  assert.equal(byPid?.id, "sess-1");
  assert.equal(refreshes, 0);
});

test("resolveAgentSession refreshes and retries on a miss", async () => {
  let refreshes = 0;
  const stale = [summary("old")];
  const fresh = [summary("old"), summary("sess-2", 99)];
  const hit = await resolveAgentSession(stale, "sess-2", async () => {
    refreshes += 1;
    return fresh;
  });
  assert.equal(hit?.id, "sess-2");
  assert.equal(refreshes, 1);
  // The pid form resolves through the refreshed list too.
  const byPid = await resolveAgentSession(stale, "99", async () => fresh);
  assert.equal(byPid?.id, "sess-2");
});

test("resolveAgentSession returns null when still missing after a refresh", async () => {
  const stale = [summary("old")];
  let refreshes = 0;
  const missing = await resolveAgentSession(stale, "sess-3", async () => {
    refreshes += 1;
    return [summary("old"), summary("other")];
  });
  assert.equal(missing, null);
  assert.equal(refreshes, 1);
  // Without a refresh callback the miss is reported straight away.
  assert.equal(await resolveAgentSession(stale, "sess-3"), null);
  // A failed refresh (null list or thrown error) degrades to null, not a throw.
  assert.equal(await resolveAgentSession(stale, "sess-3", async () => null), null);
  assert.equal(
    await resolveAgentSession(stale, "sess-3", async () => {
      throw new Error("network_error");
    }),
    null,
  );
});

test("sessionNotFoundMessage names the agent and stays actionable", () => {
  const message = sessionNotFoundMessage("sess-9");
  assert.match(message, /sess-9/);
  assert.match(message, /pi-web/);
  assert.match(message, /starting|another pi-web daemon/i);
});

test("resolveAgentSession ignores `starting` launch placeholders (not attachable yet)", async () => {
  const placeholder: SessionSummary = {
    ...summary("sess-importing", 555),
    source: "starting",
    live: false,
    launchToken: "tok-1",
  };
  const live = summary("sess-live", 777);
  // The placeholder id resolves to nothing even though it is in the list.
  assert.equal(await resolveAgentSession([placeholder], "sess-importing"), null);
  assert.equal(await resolveAgentSession([placeholder], "555"), null);
  // Once the real live summary arrives (same imported session id), it opens.
  const hit = await resolveAgentSession([placeholder], "sess-importing", async () => [live]);
  assert.equal(hit, null, "placeholder id does not match the live session id");
  const liveHit = await resolveAgentSession([placeholder], "sess-live", async () => [live]);
  assert.equal(liveHit?.id, "sess-live");
});
