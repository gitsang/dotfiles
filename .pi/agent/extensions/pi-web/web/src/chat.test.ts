/**
 * Phase 2b contract: the transcript + composer family (`ChatView`,
 * `MessageItems`, `TurnProcess`, `ToolCard`, `TurnNav`, `Markdown`,
 * `ImageGrid`, `Composer`) is shadcn/ui + Tailwind.
 *
 * `node --test` never imports `.tsx`, so the contract is pinned on the sources
 * (`readFileSync`) and the stylesheet: which shadcn/kit primitives each
 * component renders, which `aria-*` / `role` / DOM hooks survive (fold
 * semantics, `data-item-id`, `aria-controls` + `hidden`, the turn rail), that
 * the old hand-written CSS rules are gone, that the fold / scroll / composer
 * *behaviour* (pure helpers in `turns.ts` / `collapse.ts` / `keymap.ts` /
 * `drafts.ts` / `fulloutput.ts`) is untouched, and that the geometry the
 * scroll/fold logic depends on is still in the global layer.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
/** Component source without comments (prose must not trip the class scans). */
const code = (path: string): string =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const css = read("./styles.css");
const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The 8 components migrated in Phase 2b. */
const PHASE_2B = [
  "./components/ChatView.tsx",
  "./components/MessageItems.tsx",
  "./components/TurnProcess.tsx",
  "./components/ToolCard.tsx",
  "./components/TurnNav.tsx",
  "./components/Markdown.tsx",
  "./components/ImageGrid.tsx",
  "./components/Composer.tsx",
] as const;

/**
 * Live CSS hooks: `styles.css` still keys a rule (the narrow-layout overrides,
 * the folded-body `[hidden]` rule, the plugin-facing `.composer-hint`, the
 * `.markdown` renderer, the kit hit boxes) on them. Every hook listed here must
 * resolve to a rule in the stylesheet — asserted below.
 */
const LIVE_HOOKS: Record<string, string[]> = {
  "./components/ChatView.tsx": ["chat-scroll", "chat-inner", "chat-jump-latest", "chat-jump-latest-label"],
  "./components/MessageItems.tsx": ["msg-body-collapsed"],
  "./components/TurnProcess.tsx": ["turn-process-head", "turn-process-hint", "turn-process-body"],
  "./components/ToolCard.tsx": ["tool-head", "tool-body"],
  "./components/TurnNav.tsx": ["turn-nav", "turn-nav-item", "turn-nav-bar"],
  "./components/Composer.tsx": [
    "composer",
    "composer-input",
    "composer-hint",
    "composer-attach",
    "composer-send",
    "composer-stop",
    "command-desc",
  ],
  "./components/Markdown.tsx": ["markdown"],
  "./components/ImageGrid.tsx": [],
};

/**
 * Sampling hooks: element selectors with **no CSS rule of their own**, kept
 * only so the theme matrix / headless smoke can sample the fold head and the
 * composer row without depending on Tailwind class hashes. They are pinned so
 * the set cannot grow silently — a new class must either get a CSS rule
 * (`LIVE_HOOKS`) or move the Tailwind utilities instead of adding a dead name.
 */
const SAMPLING_HOOKS: Record<string, string[]> = {
  "./components/TurnProcess.tsx": ["turn-process-label", "turn-process-meta"],
  "./components/Composer.tsx": ["composer-row"],
};

/** Every non-retired hand-written class name a 2b component may still render. */
const keptHooksFor = (path: string): string[] => [
  ...(LIVE_HOOKS[path] ?? []),
  ...(SAMPLING_HOOKS[path] ?? []),
];

test("2b components: no retired hand-written class hooks and no variable fallbacks", () => {
  const retired = [
    // ChatView
    "chat-view",
    "chat-empty",
    "empty-card",
    "empty-loading",
    "empty-title",
    "empty-text",
    "empty-actions",
    "empty-hint",
    "chat-blank-hint",
    "chat-history-banner",
    "chat-history-loading",
    "chat-history-error",
    "chat-history-more",
    "chat-history-more-btn",
    "working-indicator",
    "compaction-indicator",
    // MessageItems
    "msg",
    "msg-head",
    "msg-role",
    "msg-model",
    "msg-time",
    "msg-pending",
    "bubble",
    "user-bubble",
    "assistant-bubble",
    "custom-bubble",
    "plain-text",
    "plain-pre",
    "msg-error",
    "msg-foot",
    "msg-streaming-tag",
    "stream-caret",
    "stream-cursor",
    "thinking-block",
    "thinking-label",
    "thinking-preview",
    "thinking-meta",
    "thinking-text",
    "thinking-live",
    "compaction-divider",
    "compaction-line",
    "compaction-details",
    "compaction-summary",
    "msg-fold-btn",
    "msg-fold-preview",
    "msg-fold-meta",
    // ToolCard
    "tool-card",
    "tool-status",
    "tool-name",
    "tool-args",
    "tool-meta",
    "tool-duration",
    "tool-error-label",
    "tool-truncated-chip",
    "tool-truncated",
    "tool-truncated-note",
    "tool-truncated-btn",
    "tool-truncated-error",
    "tool-preview",
    "tool-section",
    "tool-section-label",
    "tool-pre",
    "tool-empty",
    // ImageGrid
    "image-grid",
    "image-link",
    // TurnProcess
    "turn-process",
    "turn-process-spinner",
    "collapsed",
    // Composer
    "command-menu",
    "command-item",
    "command-name",
    "command-source",
    "composer-queue",
    "composer-queue-row",
    "composer-queue-tag",
    "composer-queue-text",
    "composer-images",
    "composer-image",
    "composer-toolbar",
    "composer-actions",
  ];
  for (const path of PHASE_2B) {
    const source = code(path);
    const hooks = keptHooksFor(path);
    for (const cls of retired) {
      if (hooks.includes(cls)) continue;
      assert.doesNotMatch(
        source,
        new RegExp(`["\`\\s]${cls}["\`\\s]`),
        `${path} still renders the retired .${cls} class`,
      );
    }
    // No `var(--token, fallback)` pairs in component code (token fallbacks hide
    // a missing palette entry and are banned by the design contract).
    assert.doesNotMatch(source, /var\(--[a-z0-9-]+\s*,/, `${path} uses a var(--x, fallback)`);
    // No raw colours.
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${path} hard-codes a colour`);
  }
  // `turn` is an ordinary English word in the composer copy, so the old
  // `.turn` section class is pinned on the element itself instead.
  assert.doesNotMatch(read("./components/ChatView.tsx"), /className="turn[\s"]/, "ChatView renders no .turn section class");
  // Every live hook must resolve to a CSS rule (no dead class hiding behind the
  // list) …
  for (const [path, hooks] of Object.entries(LIVE_HOOKS)) {
    for (const hook of hooks) {
      assert.ok(
        cleanCss.includes(`.${hook}`),
        `${path}: hook .${hook} is rendered but no CSS rule uses it any more`,
      );
      assert.ok(code(path).includes(hook), `${path}: live hook .${hook} is declared but not rendered`);
    }
  }
  // … and the sampling-only set is exactly the three documented selectors.
  const samplingAll = Object.values(SAMPLING_HOOKS).flat().sort();
  assert.deepEqual(
    samplingAll,
    ["composer-row", "turn-process-label", "turn-process-meta"],
    "sampling-only hooks must stay a small documented set",
  );
  for (const [path, hooks] of Object.entries(SAMPLING_HOOKS)) {
    for (const hook of hooks) {
      assert.ok(code(path).includes(hook), `${path}: sampling hook .${hook} is declared but not rendered`);
    }
  }
});

test("stylesheet: the 2b rules are gone, the geometry / fold / mobile layer stays", () => {
  for (const gone of [
    ".chat-view {",
    ".chat-jump-latest {",
    ".chat-empty {",
    ".empty-card {",
    ".msg {",
    ".msg-head {",
    ".bubble {",
    ".user-bubble {",
    ".msg-error {",
    ".thinking-block",
    ".compaction-divider {",
    ".tool-card {",
    ".tool-status",
    ".tool-head {",
    ".tool-pre {",
    ".tool-truncated {",
    ".image-grid {",
    ".image-link {",
    ".command-menu {",
    ".command-item {",
    ".composer-queue {",
    ".composer-images {",
    ".composer-image {",
    ".composer-row {",
    ".composer-input {",
    ".composer-toolbar {",
    ".composer-actions {",
    ".turn {",
    ".turn-process {",
    ".turn-process-head {",
    ".turn-process-label {",
    ".turn-process-meta {",
    ".turn-process-hint {",
    ".turn-nav {",
    ".turn-nav-item {",
    ".msg-fold-btn {",
    ".brand {",
  ]) {
    assert.ok(!cleanCss.includes(`\n${gone}`), `styles.css still carries the retired rule "${gone}"`);
  }

  // --- geometry the scroll / fold / layout contracts depend on --------------
  assert.match(cleanCss, /\.chat-scroll \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;[^}]*overflow-anchor: none;/);
  assert.match(cleanCss, /\.chat-inner \{[^}]*max-width: var\(--chat-w\)/);
  assert.match(cleanCss, /\.composer-dock \{[^}]*padding-right: var\(--turn-nav-w\)/);
  assert.match(cleanCss, /\.composer \{[^}]*padding: 10px 14px 10px;/);
  // plugin-facing hook: `pi-statusline` renders its own `.composer-hint` fallback.
  assert.match(cleanCss, /\.composer-hint \{[^}]*color: var\(--text-faint\)/);
  // folded bodies keep their element (aria-controls) but must not render.
  assert.match(
    cleanCss,
    /\.turn-process-body\[hidden\],\s*\n\s*\.tool-body\[hidden\],\s*\n\s*\.msg-body-collapsed \{\s*display: none;/,
    "folded bodies hidden",
  );
  // `.chip` is gone: Phase 2c-1 migrated `StartCliDialog`, its last user (the
  // Recent-directories pills are shadcn `Button`s on the accent tokens now), so
  // the hand-written pill box must not come back — Tailwind's preflight would
  // otherwise flatten a bare `<button>` (measured: padding 0 / border 0 /
  // display block).
  assert.doesNotMatch(cleanCss, /\n\.chip \{/, "the retired .chip pill box must be gone");
  assert.doesNotMatch(cleanCss, /button\.cwd-suggestion/, "the retired cwd suggestion pill must be gone");
  // the ≤480px drop of the `，点击展开` hint (it stays in aria-label / title).
  const phoneBlock = /@media \(max-width: 480px\) \{([\s\S]*?)\n\}/.exec(cleanCss);
  assert.ok(phoneBlock, "≤480px block");
  assert.match(phoneBlock[1], /\.turn-process-hint \{[^}]*display: none;/);

  // --- mobile / touch layer -------------------------------------------------
  const narrow = cleanCss.slice(cleanCss.indexOf("@media (max-width: 820px)"));
  assert.match(narrow, /\.composer-input,\s*\n\s*\[data-slot="input"\] \{\s*font-size: 16px;/);
  assert.match(narrow, /\.composer-send \{[^}]*min-width: 48px;[^}]*min-height: 44px;/);
  assert.match(narrow, /\.composer-stop \{[^}]*width: 44px;[^}]*height: 44px;/);
  assert.match(narrow, /\.chat-jump-latest \{[^}]*min-width: 44px;[^}]*height: 44px;/);
  assert.match(narrow, /\.tool-head \{\s*min-height: 40px;/);
  assert.match(narrow, /\.turn-process-head \{\s*padding: 6px 12px 6px 9px;/);
  assert.match(narrow, /\.command-desc \{\s*display: none;/);
  assert.match(narrow, /\.composer \{\s*padding-bottom: calc\(8px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  // soft keyboard: the composer hint hides and the transcript tightens.
  assert.match(cleanCss, /html\.keyboard-open \.composer-hint \{\s*display: none;/);
  assert.match(cleanCss, /html\.keyboard-open \.chat-inner \{\s*padding-bottom: 12px;/);

  // --- turn rail geometry ---------------------------------------------------
  assert.match(cleanCss, /--turn-nav-w: 34px;/);
  const wide = /@media \(max-width: 900px\) \{([\s\S]*?)\n\}/.exec(cleanCss);
  assert.ok(wide, "≤900px block");
  assert.match(wide[1], /--turn-nav-w: 14px;/);
  assert.match(wide[1], /\.turn-nav \{[^}]*width: 14px;/);
  assert.match(wide[1], /\.turn-nav-item \{[^}]*height: 12px;/);
  assert.match(wide[1], /\.turn-nav-bar \{\s*width: 6px;/);
  assert.match(wide[1], /\.turn-nav-item:hover \.turn-nav-bar,\s*\n\s*\.turn-nav-item:focus-visible \.turn-nav-bar,\s*\n\s*\.turn-nav-item\[data-active="true"\] \.turn-nav-bar \{\s*width: 8px;/);
  // the retired narrow tick blocks (8×8 squares, hidden chip chrome) stay gone.
  assert.doesNotMatch(wide[1], /\.turn-nav-num,/);
  assert.doesNotMatch(wide[1], /\.turn-nav-item\.active \{/);
  const narrowest = /@media \(max-width: 560px\) \{([\s\S]*?)\n\}/.exec(cleanCss);
  assert.ok(narrowest, "≤560px block");
  assert.match(narrowest[1], /--turn-nav-w: 0px;/);
  assert.match(narrowest[1], /\.turn-nav \{\s*display: none;/);

  // --- markdown global rendering layer (unchanged) -------------------------
  assert.match(cleanCss, /\.markdown pre \{[^}]*background: var\(--code-bg\)/);
  assert.match(cleanCss, /\.markdown table \{[^}]*overflow-x: auto;/);
  assert.match(cleanCss, /\.markdown ul,\s*\n\.markdown ol \{\s*list-style: revert;/);

  // --- base layer: element rules must not beat Tailwind utilities ----------
  // (`button, input, textarea { font: inherit; color: inherit }` unlayered used
  // to swallow every `text-*` utility on shadcn buttons / the composer field.)
  const baseLayer = /@layer base \{([\s\S]*?)\n\}/.exec(cleanCss);
  assert.ok(baseLayer, "@layer base block");
  assert.match(baseLayer[1], /button,\s*\n\s*input,\s*\n\s*textarea \{\s*font: inherit;\s*color: inherit;/);
  assert.doesNotMatch(
    cleanCss,
    /\nbutton,\s*\ninput,\s*\ntextarea \{/,
    "the font/color reset must live inside @layer base",
  );
  // The layout hooks that MUST beat Tailwind utilities stay unlayered.
  assert.match(cleanCss, /\n\.chat-scroll \{/);

  // --- 2b tones are bridged as single pi-web tokens ------------------------
  for (const [name, token] of [
    ["color-scrim-strong", "scrim-strong"],
    ["color-on-scrim", "text-on-scrim"],
    ["color-code", "code-bg"],
    ["color-purple-soft", "purple-soft"],
    ["color-warning-foreground", "amber-text"],
    ["color-primary-strong", "accent-strong"],
  ] as const) {
    assert.match(
      cleanCss,
      new RegExp(`--${name}:\\s*var\\(--${token}\\)\\s*;`),
      `missing bridge --${name}: var(--${token})`,
    );
  }
});

test("fold DOM contract: aria-expanded/controls, hidden body, data-fold-state, mounted-only-when-open", () => {
  const turnProcess = read("./components/TurnProcess.tsx");
  const toolCard = read("./components/ToolCard.tsx");
  const messageItems = read("./components/MessageItems.tsx");

  // TurnProcess: fold store default = running, body stays in the DOM.
  assert.match(turnProcess, /useFoldValue\(sessionId, turnFoldKey\(turn\.key\), running\)/);
  assert.match(turnProcess, /data-fold-state=\{open \? "open" : "closed"\}/);
  assert.match(turnProcess, /aria-busy=\{running \|\| undefined\}/);
  assert.match(turnProcess, /aria-expanded=\{open\}/);
  assert.match(turnProcess, /aria-controls=\{bodyId\}/);
  assert.match(turnProcess, /id=\{bodyId\}\s*\n\s*hidden=\{!open\}/);
  assert.match(turnProcess, /\{open &&\s*\n\s*turn\.process\.map/);
  // The head keeps the full sentence in aria-label and a short title tooltip.
  assert.match(turnProcess, /aria-label=\{turnFoldAria\(turn, open, running\)\}/);
  assert.match(turnProcess, /title=\{title\}/);
  // shadcn Button head (not a hand-styled button) + lucide chevron/spinner.
  assert.match(turnProcess, /from "@\/components\/ui\/button"/);
  assert.match(turnProcess, /import \{ ChevronRight, LoaderCircle \} from "lucide-react"/);
  assert.doesNotMatch(turnProcess, /<button/, "fold head is the shadcn Button");

  // ToolCard: collapsed by default, error cards open, body mounted only when open.
  assert.match(toolCard, /useFoldValue\(sessionId, toolFoldKey\(item\.id\), item\.status === "error"\)/);
  assert.match(toolCard, /aria-expanded=\{open\}/);
  assert.match(toolCard, /aria-controls=\{bodyId\}/);
  assert.match(toolCard, /id=\{bodyId\}\s*\n\s*hidden=\{!open\}/);
  assert.match(toolCard, /\{open && \(/);
  assert.match(toolCard, /from "@\/components\/ui\/button"/);
  assert.doesNotMatch(toolCard, /<button/, "tool head is the shadcn Button");
  // Truncation: hint + on-demand /full load; `loadFullToolOutput` only reachable
  // from the truncated row (so a folded card can never fetch).
  assert.match(toolCard, /const \[open, setOpen\] = useFoldValue/);
  assert.match(toolCard, /showTruncatedHint && truncation/);
  assert.match(toolCard, /Click to load full output/);
  assert.match(toolCard, /output truncated — \{formatBytes\(truncation\.originalBytes\)\} total/);
  assert.match(toolCard, /<TruncationRow/);
  assert.equal(
    toolCard.match(/handleLoadFull/g)?.length,
    2,
    "onLoadFull is only wired to the truncated row (never on fold/unfold)",
  );

  // CustomMessage: fold toggle keeps its aria sentence, the body stays in the DOM
  // (aria-controls resolves) and is only rendered while open.
  assert.match(messageItems, /useFoldValue\(sessionId, customFoldKey\(item\.id\), false\)/);
  assert.match(messageItems, /aria-expanded=\{open\}/);
  assert.match(messageItems, /aria-controls=\{bodyId\}/);
  assert.match(messageItems, /aria-hidden=\{bodyCollapsed \? true : undefined\}/);
  assert.match(messageItems, /bodyCollapsed && "msg-body-collapsed"/);
  assert.match(messageItems, /\{\(!foldable \|\| open\) && /);
  assert.match(messageItems, /const foldable = !opener && isFoldableCustomText\(item\.text\)/, "an opener is never folded");
  // Thinking / compaction use the shadcn Collapsible with wired ids.
  assert.match(messageItems, /<Collapsible open=\{open\} onOpenChange=\{setOpen\}/);
  assert.match(messageItems, /useFoldValue\(sessionId \?\? "", foldKey, false\)/);
  assert.equal(
    messageItems.match(/<CollapsibleContent id=\{bodyId\}>/g)?.length,
    2,
    "thinking and compaction contents carry the id the trigger controls",
  );
  assert.match(messageItems, /aria-controls=\{bodyId\}/);
  // Items keep the `data-item-id` hook ChatView's prepend restore measures.
  assert.equal(
    messageItems.match(/data-item-id=/g)?.length,
    4,
    "user / assistant / custom / compaction items keep data-item-id",
  );
});

test("turn rail: in-flow --turn-nav-w column, line buttons, hover card and keyboard navigation (no ScrollArea)", () => {
  const nav = code("./components/TurnNav.tsx");
  // Geometry: in-flow column of `--turn-nav-w`, own hidden-scrollbar scrollbox.
  assert.match(nav, /w-\[var\(--turn-nav-w\)\]/);
  assert.match(nav, /self-stretch/);
  assert.match(nav, /overflow-y-auto/);
  assert.match(nav, /\[scrollbar-width:none\]/);
  assert.doesNotMatch(nav, /ScrollArea/, "the rail must keep its own scrollbox (geometry + chip-scroll logic)");
  // Semantics: labelled landmark, line buttons with `data-nav-key` + aria-current.
  assert.match(nav, /aria-label="Turn navigation"/);
  assert.match(nav, /from "@\/components\/ui\/button"/);
  assert.match(nav, /data-nav-key=\{entry\.key\}/);
  assert.match(nav, /aria-label=\{entry\.title\}/);
  assert.doesNotMatch(nav, /title=\{entry\.title\}/, "a native title tooltip would double up with the Radix hover card");
  assert.match(nav, /aria-current=\{active \? "true" : undefined\}/);
  assert.match(nav, /data-active=\{active \? "true" : undefined\}/);
  assert.doesNotMatch(nav, /<button/, "lines are shadcn Buttons");
  // Horizontal lines: one 2px bar per turn, 10px → 18px, accent when active.
  assert.match(nav, /turn-nav-bar/);
  assert.match(nav, /h-\[2px\] rounded-full/);
  assert.match(nav, /w-\[10px\] bg-input/, "inactive line: short and low-contrast (--border-strong)");
  assert.match(nav, /"w-\[18px\] bg-primary"/, "active line: long and accent");
  assert.match(nav, /entry\.hasError && !active && "bg-destructive"/, "a failed turn keeps a destructive line");
  assert.doesNotMatch(nav, /turn-nav-num|turn-nav-dot/, "the number chip and error dot are gone");
  // Hover / keyboard focus lengthens that line (no transition under reduced motion).
  assert.match(nav, /group\/nav h-\[16px\] w-full/);
  assert.match(nav, /hover:bg-transparent/, "the ghost hover surface is suppressed (the line is the affordance)");
  assert.match(nav, /group-hover\/nav:w-\[18px\]/);
  assert.match(nav, /group-focus-visible\/nav:w-\[18px\]/);
  assert.match(nav, /transition-\[width\] duration-200 ease-out/);
  assert.match(nav, /motion-reduce:transition-none/);
  // Hover card: Radix Tooltip (global provider) opening on the left with the
  // turn summary — number, opener preview, answer preview, step/tool meta.
  assert.match(nav, /from "@\/components\/ui\/tooltip"/);
  assert.match(nav, /<TooltipTrigger asChild>/);
  assert.match(nav, /<TooltipContent side="left" sideOffset=\{8\}/);
  assert.match(nav, /w-64 max-w-64 flex-col items-start gap-1/, "the multi-line card overrides the default inline-flex row");
  assert.match(nav, /#\{entry\.number\}/);
  assert.match(nav, /entry\.text \|\| "（无用户消息）"/);
  assert.match(nav, /entry\.answer && <span/, "the answer preview renders only when the turn has one");
  assert.match(nav, /navEntryMeta\(entry\)/);
  // Keyboard: ArrowUp/ArrowDown/Home/End move between lines and jump.
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
    assert.ok(nav.includes(`key !== "${key}"`), `TurnNav handles ${key}`);
  }
  assert.match(nav, /next\.focus\(\);/);
  assert.match(nav, /onJump\(nextKey\)/);
  // Active chip is kept in view when the rail overflows.
  assert.match(nav, /rail\.scrollTop -= railRect\.top - nodeRect\.top \+ 6;/);
  assert.match(nav, /rail\.scrollTop \+= nodeRect\.bottom - railRect\.bottom \+ 6;/);
});

test("ChatView: transcript turn rendering, prepend restore and stick-to-bottom logic stay", () => {
  const chat = read("./components/ChatView.tsx");
  // The scroll container stays our own element (the fold/stick math keys on it).
  assert.match(chat, /<div className="chat-scroll" ref=\{scrollRef\} onScroll=\{handleScroll\}>/);
  assert.doesNotMatch(chat, /ScrollArea/, "no Radix ScrollArea around the transcript");
  assert.match(chat, /useLayoutEffect\(/);
  assert.match(chat, /el\.scrollTop = el\.scrollHeight;/);
  assert.match(chat, /findItemOffset\(/);
  assert.match(chat, /const STICK_THRESHOLD_PX = 80;/);
  // Turns: section per turn keyed by `data-turn-key`, opener + fold + answer.
  assert.match(chat, /data-turn-key=\{turn\.key\}/);
  assert.match(chat, /<ConversationItemView item=\{turn\.opener\}[^>]*opener \/>/);
  assert.match(chat, /isTurnRunning\(turn, index === lastTurnIndex, conv\.state === "busy"\)/);
  assert.match(chat, /<TurnNav entries=\{navEntries\} activeKey=\{activeKey\} onJump=\{jumpToTurn\} \/>/);
  // History paging + banners + jump-to-latest are shadcn Buttons now.
  assert.match(chat, /from "@\/components\/ui\/button"/);
  assert.match(chat, /onLoadOlder/);
  assert.match(chat, /Load older messages/);
  assert.match(chat, /Retry/);
  assert.match(chat, /aria-label="Jump to the latest message"/);
  assert.match(chat, /chat-jump-latest/);
  assert.match(chat, /const jumpToLatest = useCallback/);
  // Empty / loading / starting screens keep their copy and the kit buttons.
  for (const copy of ["No session selected", "No sessions yet", "Start CLI", "Import session", "Starting pi CLI…"]) {
    assert.ok(chat.includes(copy), `ChatView keeps the empty-state copy "${copy}"`);
  }
  assert.match(chat, /<Btn variant="default" size="default" onClick=\{onStartCli\}>/);
  // The empty / loading screens are shadcn `Card`s (`min(440px,100%)` wide; the
  // loading ones keep their dashed edge) with the copy + kit buttons inside.
  assert.match(chat, /import \{ Card \} from "@\/components\/ui\/card"/, "empty/loading screens use shadcn Card");
  assert.match(chat, /const SCREEN_CARD_CLASS =\s*"w-\[min\(440px,100%\)\][^"]*border border-border[^"]*text-center ring-0";/);
  assert.match(chat, /const SCREEN_CARD_LOADING_CLASS = `\$\{SCREEN_CARD_CLASS\} border-dashed`;/, "loading cards keep the dashed edge");
  assert.match(chat, /<Card className=\{SCREEN_CARD_CLASS\}>/, "the no-session screen is a Card");
  assert.equal(chat.split("<Card className={SCREEN_CARD_LOADING_CLASS}>").length - 1, 2, "starting + loading screens are Cards");
  // Compaction / working indicators stay status regions.
  assert.match(chat, /role="status"/);
  assert.match(chat, /role="alert"/);
  // `reportWebFocus` belongs to App, not to these components.
  assert.doesNotMatch(chat, /reportWebFocus/);
});

test("Composer: keymap send/steer, drafts, slash listbox, attachments and shadcn primitives", () => {
  const composer = read("./components/Composer.tsx");
  // shadcn primitives + kit buttons.
  assert.match(composer, /from "@\/components\/ui\/textarea"/);
  assert.match(composer, /from "@\/components\/ui\/badge"/);
  assert.match(composer, /<Textarea/);
  assert.match(composer, /<IconButton/);
  assert.match(composer, /import \{[^}]*\} from "lucide-react"/);
  assert.doesNotMatch(composer, /<textarea/, "the input is the shadcn Textarea");
  // Keymap behaviour: submit / newline / interrupt resolved through `keymap`.
  assert.match(composer, /actionForEvent\(keymap, event\)/);
  assert.match(composer, /if \(event\.nativeEvent\.isComposing\) return;/, "IME composition never sends");
  assert.match(composer, /if \(busy\) void send\("steer"\);/);
  assert.match(composer, /else void send\(undefined\);/);
  assert.match(composer, /if \(action === "interrupt"\)/);
  assert.match(composer, /insertNewline\(text, element\.selectionStart, element\.selectionEnd\)/);
  // Drafts: per-session store, saved on edit, restored on session switch.
  assert.match(composer, /draftStore\(\)\.set\(sessionId, value\)/);
  assert.match(composer, /draftStore\(\)\.get\(sessionId\)/);
  assert.match(composer, /draftStore\(\)\.remove\(target\.clearDraftFor\)/);
  // Auto-grow capped at 220px.
  assert.match(composer, /el\.style\.height = `\$\{Math\.min\(el\.scrollHeight, 220\)\}px`/);
  // Slash command menu keeps its listbox contract and keyboard handling; the
  // rows are cmdk (`Command`), so listbox / option roles and `aria-selected`
  // come from cmdk and the textarea's highlight index drives its `value`.
  assert.match(composer, /import \{[^}]*\bCommand\b[^}]*\} from "@\/components\/ui\/command"/);
  assert.match(composer, /const COMMAND_MENU_ID = "composer-command-menu";/);
  assert.match(composer, /<Command\s+ref=\{menuRef\}\s+id=\{COMMAND_MENU_ID\}/, "the panel keeps its id for aria-controls");
  assert.match(composer, /shouldFilter=\{false\}/, "matchSlashCommands owns the filtering");
  assert.match(composer, /value=\{activeValue\}/, "the highlight index drives cmdk's selected value");
  assert.match(composer, /const activeValue = [^\n]*normalizeCommandName/, "value comes from the active slash row");
  assert.match(composer, /<CommandList label="Slash commands" className="max-h-none[^"]*"/, "cmdk listbox named (aria-label from label), not its own scroll box");
  // The scroll box is the cmdk root, and it is keyboard reachable: cmdk pins
  // `tabIndex={-1}` on the listbox *after* spreading our props but spreads them
  // *after* its own root `tabIndex`, so a long list can only be a focusable
  // scroll region through the root (axe `scrollable-region-focusable`).
  assert.match(composer, /<Command\n\s+ref=\{menuRef\}\n[\s\S]*?tabIndex=\{0\}/, "the panel root is the scroll region and a tab stop");
  assert.match(composer, /tabIndex=\{0\}\n\s+className="h-auto max-h-\[min\(38vh,300px\)\][^"]*overflow-y-auto/, "the root owns the max height + scroll");
  assert.doesNotMatch(composer, /<CommandList[^>]*tabIndex=/, "cmdk overwrites a tabIndex on the listbox");
  assert.match(
    composer,
    /rows\?\.\[activeIndex\]\?\.scrollIntoView\(\{ block: "nearest" \}\)/,
    "the highlighted row is kept in the scroll box",
  );
  assert.match(composer, /<CommandItem/, "rows are cmdk options (role=option + aria-selected)");
  assert.match(composer, /onSelect=\{\(\) => complete\(command\)\}/, "Enter/click completes the row");
  assert.doesNotMatch(
    composer,
    /role="listbox"|aria-selected=\{|<[A-Za-z]+\s[^>]*role="option"/,
    "listbox ARIA comes from cmdk",
  );
  assert.match(composer, /aria-expanded=\{menuOpen\}/);
  assert.match(composer, /aria-controls=\{menuOpen \? COMMAND_MENU_ID : undefined\}/);
  for (const key of ['event.key === "ArrowDown"', 'event.key === "ArrowUp"', 'event.key === "Escape"', 'event.key === "Tab" || isPlainEnter(event)']) {
    assert.ok(composer.includes(key), `slash menu handles ${key}`);
  }
  assert.match(composer, /setMenuDismissed\(true\);/, "Escape only dismisses the menu");
  assert.doesNotMatch(composer, /<button/, "slash rows / image remove are shadcn Buttons");
  // Attachments: ≤4 images, ≤5 MB each, remove button labelled, errors toasted.
  assert.match(composer, /const MAX_IMAGES = 4;/);
  assert.match(composer, /const MAX_IMAGE_BYTES = 5 \* 1024 \* 1024;/);
  assert.match(composer, /At most \$\{MAX_IMAGES\} images per prompt/);
  assert.match(composer, /is larger than 5 MB/);
  assert.match(composer, /aria-label=\{`Remove \$\{image\.name\}`\}/);
  assert.match(composer, /accept="image\/\*"/);
  // Send / attach / stop keep their labels + the mobile hit-box hooks.
  assert.match(composer, /label="Attach images"/);
  assert.match(composer, /label=\{sending \? sendingLabel : "Send"\}/);
  assert.match(composer, /className="composer-send"/);
  assert.match(composer, /className="composer-stop"/);
  assert.match(composer, /aria-label="Message"/);
  // Queue strip keeps its status role + per-mode tags.
  assert.match(composer, /aria-label="Queued messages"/);
  assert.match(composer, /data-queue-mode=\{row\.mode\}/);
  assert.match(composer, /row\.mode === "steer"/);
  assert.match(composer, /row\.mode === "follow-up"/);
  // Composer status slot still replaces the hint.
  assert.match(composer, /<PluginSlot name="composer\.status" host=\{statusHost\} \/>/);
  assert.match(composer, /className="composer-hint"/);
  // Read-only while sending (never `disabled`, which would drop the soft keyboard).
  assert.match(composer, /disabled=\{!ready\}/);
  assert.match(composer, /readOnly=\{sending\}/);
  // No shortcuts menu / keybinding override handlers (single settings page).
  assert.doesNotMatch(composer, /ShortcutsMenu|shortcuts-menu|onSetKeybindingOverride/);
});

test("Markdown: marked + DOMPurify sanitising contract is untouched", () => {
  const markdown = read("./components/Markdown.tsx");
  assert.match(markdown, /import \{ marked \} from "marked"/);
  assert.match(markdown, /import DOMPurify from "dompurify"/);
  assert.match(markdown, /marked\.setOptions\(\{ gfm: true, breaks: true \}\)/);
  assert.match(markdown, /DOMPurify\.sanitize\(html, \{ USE_PROFILES: \{ html: true \} \}\)/);
  assert.match(markdown, /export function renderMarkdown\(source: string\): string/);
  assert.match(markdown, /export const Markdown = memo\(/);
  assert.match(markdown, /className=\{`markdown\$\{className \? ` \$\{className\}` : ""\}`\}/);
  assert.match(markdown, /dangerouslySetInnerHTML=\{\{ __html: html \}\}/);
  // Links are hardened (new tab, noopener) after sanitising.
  assert.match(markdown, /anchor\.setAttribute\("target", "_blank"\)/);
  assert.match(markdown, /anchor\.setAttribute\("rel", "noopener noreferrer"\)/);
  // Fallback path escapes raw source instead of injecting it.
  assert.match(markdown, /html = `<p>\$\{escapeHtml\(source\)\}<\/p>`;/);
});

test("ImageGrid: lazy thumbnails in new-tab links on host tokens", () => {
  const grid = read("./components/ImageGrid.tsx");
  assert.match(grid, /target="_blank"/);
  assert.match(grid, /rel="noopener noreferrer"/);
  assert.match(grid, /title="Open image"/);
  assert.match(grid, /loading="lazy"/);
  assert.match(grid, /alt=\{`Image attachment \$\{index \+ 1\}`\}/);
  assert.match(grid, /max-h-\[200px\] max-w-\[min\(240px,100%\)\]/);
  assert.match(grid, /border-border bg-card/);
});

test("no un-migrated dialog is left: ImportDialog is Tailwind + shadcn and its legacy CSS is gone", () => {
  // Regression guard for the class of bug the reviewer caught with `.chip`
  // (Phase 2b deleted it while `StartCliDialog` still rendered it): every static
  // class token a hand-written dialog rendered had to resolve to a rule here.
  // Phase 2c-1 migrated `StartCliDialog`, the settings page and `LayoutResizer`;
  // Phase 2c-2 migrated the last hand-written dialog (`ImportDialog.tsx` plus the
  // new `ImportableRow` / `ImportTree`), so `UN_MIGRATED` is empty — no dialog is
  // un-migrated any more and the retired rules must be gone for good.
  const UN_MIGRATED: readonly string[] = [];
  assert.equal(UN_MIGRATED.length, 0, "every dialog is on the kit / shadcn now");
  for (const selector of [
    ".modal-backdrop {",
    ".modal-card {",
    ".modal-head {",
    ".modal-title {",
    ".modal-text {",
    ".modal-spacer {",
    ".modal-actions {",
    ".modal-error {",
    ".modal-card-wide {",
    ".field {",
    ".field-label {",
    ".field-hint {",
    ".text-input {",
    ".badge {",
    ".badge-sm {",
    '.badge[class*="source-live"] {',
    '.badge[class*="source-starting"] {',
    ".badge.source-foreign {",
    ".import-dialog {",
    ".import-toolbar {",
    ".import-search {",
    ".import-list {",
    ".import-empty {",
    ".import-group {",
    ".import-group-head {",
    ".import-row {",
    ".import-row:hover {",
    ".import-row.selected {",
    ".import-row-main {",
    ".import-row-actions {",
    ".import-switch {",
    ".import-count {",
  ]) {
    assert.ok(!cleanCss.includes(selector), `retired hand-written dialog rule "${selector}" must be gone`);
  }
  // No component may render the retired hooks again. The six `import-row*` names
  // survive as sampling hooks only (`importDialog.test.ts` pins that set); they
  // have no stylesheet rule any more.
  for (const path of [
    "./components/ImportDialog.tsx",
    "./components/ImportableRow.tsx",
    "./components/ImportTree.tsx",
  ]) {
    const source = code(path);
    for (const legacy of [
      "modal-backdrop",
      "modal-card",
      "modal-error",
      "text-input",
      "badge",
      "import-dialog",
      "import-list",
      "import-switch",
      "field-label",
      "field-hint",
    ]) {
      assert.doesNotMatch(
        source,
        new RegExp(`["\`\\s]${legacy}["\`\\s]`),
        `${path} still renders the retired .${legacy} class`,
      );
    }
    // Search hits are rendered as <mark> text nodes, never injected as HTML.
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/, `${path} renders no raw HTML`);
  }
  // `StartCliDialog` (2c-1) stays Tailwind + shadcn as well.
  const startCli = code("./components/StartCliDialog.tsx");
  assert.doesNotMatch(startCli, /className=\{`chip|\bchip\b|modal-card|text-input\b|cwd-suggestion/, "Start CLI is Tailwind + shadcn now");
  assert.match(startCli, /from "@\/components\/ui\/button"/, "recent-directory pills are shadcn Buttons");
});
