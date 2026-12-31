/**
 * Phase 1 contract: the shadcn kit wrappers (`src/components/kit/*`), the
 * lucide icon switch (`Icons.tsx`), and the sonner toast bridge.
 *
 * `node --test` never imports `.tsx`, so the wrapper *logic* lives in the pure
 * `kit/model.ts` + `toast.ts` (imported directly here) while the component
 * *wiring* is pinned on the source (`readFileSync`), asserting semantics
 * (`aria-label`, `aria-modal`, `role`, shadcn/lucide/sonner imports) instead of
 * old hand-written class names or SVG markup.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

import {
  TOOLTIP_DELAY_MS,
  dialogDismissAllowed,
  iconButtonAria,
  isDialogOpener,
  tooltipEnabled,
} from "./components/kit/model.ts";
import { TOAST_DURATION_MS, toastDurationMs, toastKey, toastVariant } from "./toast.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

/** Every component source under `src/components` except the vendored `ui/` layer. */
const componentSources: { path: string; source: string }[] = (
  readdirSync(new URL("./components/", import.meta.url), { recursive: true }) as string[]
)
  .map(String)
  .filter((path) => path.endsWith(".tsx") && !path.startsWith("ui/"))
  .map((path) => ({ path, source: read(`./components/${path}`) }));

const componentSource = (path: string): string => read(`./components/${path}`);

// ---------------------------------------------------------------------------
// Pure model
// ---------------------------------------------------------------------------

test("iconButtonAria: label becomes aria-label; aria-pressed only for toggles", () => {
  assert.deepEqual(iconButtonAria("Settings"), { "aria-label": "Settings" });
  assert.deepEqual(iconButtonAria("  Close  "), { "aria-label": "Close" });
  // A toggle emits its state even when false (aria-pressed="false" is meaningful).
  assert.deepEqual(iconButtonAria("Pin", true), { "aria-label": "Pin", "aria-pressed": true });
  assert.deepEqual(iconButtonAria("Pin", false), { "aria-label": "Pin", "aria-pressed": false });
  // The accessible name is mandatory: a tooltip is never the only name.
  assert.throws(() => iconButtonAria(""), /non-empty accessible name/);
  assert.throws(() => iconButtonAria("   "), /non-empty accessible name/);
});

test("tooltipEnabled: hover tooltips only on fine pointers with an enabled trigger", () => {
  assert.equal(tooltipEnabled({ coarsePointer: false }), true);
  assert.equal(tooltipEnabled({ coarsePointer: false, disabled: false, tooltip: true }), true);
  // Touch devices keep the aria-label only.
  assert.equal(tooltipEnabled({ coarsePointer: true }), false);
  // A disabled trigger skips the tooltip root (Radix would never open it).
  assert.equal(tooltipEnabled({ coarsePointer: false, disabled: true }), false);
  // Explicit opt-out wins on desktop too.
  assert.equal(tooltipEnabled({ coarsePointer: false, tooltip: false }), false);
  assert.ok(TOOLTIP_DELAY_MS > 0, "tooltip provider delay");
});

test("dialogDismissAllowed: every dismiss path is swallowed while busy", () => {
  for (const reason of ["escape", "outside", "close"] as const) {
    assert.equal(dialogDismissAllowed({ reason }), true, `${reason} closes an idle dialog`);
    assert.equal(dialogDismissAllowed({ busy: false, reason }), true, `${reason} closes an idle dialog`);
    assert.equal(dialogDismissAllowed({ busy: true, reason }), false, `${reason} is ignored while busy`);
  }
});

test("isDialogOpener: body / html and anything inside a dialog never become the opener", () => {
  const el = (tagName: string, insideDialog = false): { tagName: string; closest: (s: string) => unknown } => ({
    tagName,
    closest: (selector) => (insideDialog && selector === '[data-slot="dialog-content"]' ? {} : null),
  });
  // A real opener: the gear, the header `Start CLI` button, any control.
  assert.equal(isDialogOpener(el("BUTTON")), true);
  assert.equal(isDialogOpener(el("A")), true);
  // Nothing focused → nothing to restore (focus would fall to <body> either way).
  assert.equal(isDialogOpener(null), false);
  assert.equal(isDialogOpener(undefined), false);
  assert.equal(isDialogOpener(el("BODY")), false);
  assert.equal(isDialogOpener(el("body")), false);
  assert.equal(isDialogOpener(el("HTML")), false);
  // A re-render after the dialog's own `<Input autoFocus />` moved focus in must
  // not replace the opener with the dialog's field.
  assert.equal(isDialogOpener(el("INPUT", true)), false);
  assert.equal(isDialogOpener(el("BUTTON", true)), false);
});

test("toast model: kinds keep their durations and dedupe key", () => {
  assert.deepEqual(TOAST_DURATION_MS, { error: 6500, info: 3500, success: 3500 });
  assert.equal(toastDurationMs("error"), 6500);
  assert.equal(toastDurationMs("info"), 3500);
  assert.equal(toastDurationMs("success"), 3500);
  for (const kind of ["error", "info", "success"] as const) {
    assert.equal(toastVariant(kind), kind, "pi-web kinds map 1:1 onto sonner variants");
  }
  // Same kind + same text collapses; kind or text change makes a new key.
  assert.equal(toastKey("error", "Send failed"), toastKey("error", "Send failed"));
  assert.notEqual(toastKey("error", "Send failed"), toastKey("info", "Send failed"));
  assert.notEqual(toastKey("error", "Send failed"), toastKey("error", "Stop failed"));
  // The key never collides a kind with a text that contains the separator.
  assert.notEqual(toastKey("error", "a\u0000b"), toastKey("error", "a"));
});

// ---------------------------------------------------------------------------
// Icons: lucide-react only
// ---------------------------------------------------------------------------

test("Icons.tsx is retired: lucide-react is imported directly everywhere", () => {
  // Phase 2c: the last call site (`SettingsAppearance`) imports lucide
  // directly, so the shim is deleted instead of kept as an empty barrel.
  assert.equal(existsSync(new URL("./components/Icons.tsx", import.meta.url)), false, "Icons.tsx deleted");
  // Aliases that only ever existed in the shim (the other barrel names —
  // `XIcon`, `CheckIcon`, `ArrowDownIcon`, `SunIcon`, … — are real lucide-react
  // exports, so importing them from lucide directly is legitimate).
  const shimOnlyNames = ["ChevronIcon", "StopIcon", "LogoutIcon", "RefreshIcon", "AlertIcon", "OfflineIcon", "GearIcon"];
  for (const { path, source } of componentSources) {
    assert.doesNotMatch(source, /from "\.\/Icons\.tsx"|from "\.\/Icons"|from "\.\.\/Icons"/, `${path} still imports the Icons shim`);
    for (const name of shimOnlyNames) {
      assert.ok(!new RegExp(`\\b${name}\\b`).test(source), `${path} still uses the shim-only icon alias ${name}`);
    }
    for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
      const names = match[1].split(",").map((part) => part.trim().split(/\s+as\s+/)[0]);
      const from = match[2];
      // Any lucide import must use the current names, never a shim alias.
      if (from === "lucide-react") {
        assert.ok(!names.includes("GearIcon"), `${path} uses the shim name GearIcon`);
      }
    }
  }
  // The chevron rotation the fold heads / menu triggers use is still the shared
  // `.chevron` / `.open` CSS hook, applied directly on the lucide icon.
  const turnProcess = componentSource("TurnProcess.tsx");
  assert.match(turnProcess, /import \{[^}]*\bChevronRight\b[^}]*\} from "lucide-react"/);
  assert.match(turnProcess, /<ChevronRight className=\{cn\("chevron size-\[13px\]", open && "open"\)\} aria-hidden="true" \/>/);
});

test("no hand-drawn SVG and no raw colour in any host component", () => {
  for (const { path, source } of componentSources) {
    assert.doesNotMatch(source, /<svg/i, `${path} draws its own SVG`);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${path} hard-codes a colour`);
  }
});

// ---------------------------------------------------------------------------
// Kit wrappers
// ---------------------------------------------------------------------------

test("IconButton: shadcn Button + Radix Tooltip, mandatory aria-label, touch-safe", () => {
  const source = componentSource("kit/IconButton.tsx");
  assert.match(source, /from "@\/components\/ui\/button"/, "wraps shadcn Button");
  assert.match(source, /from "@\/components\/ui\/tooltip"/, "wraps the shadcn Tooltip");
  assert.match(source, /variant = "ghost"/, "default variant is the shell's quiet icon look");
  assert.match(source, /size = "icon"/, "default size is icon-only");
  assert.match(source, /data-kit="icon-btn"/, "kit hit-box hook");
  assert.match(source, /iconButtonAria\(label, pressed\)/, "aria-label / aria-pressed from the pure model");
  assert.match(source, /tooltipEnabled\(\{ coarsePointer, disabled, tooltip: tooltip !== false \}\)/, "tooltip gating");
  assert.match(source, /useCoarsePointer\(\)/, "touch devices drop the tooltip");
  assert.match(source, /<TooltipTrigger asChild>/, "trigger composes with the Button");
  assert.match(source, /<TooltipContent\s+side=\{side\}/, "tooltip side is configurable");
  assert.doesNotMatch(source, /\btitle=/, "no native title attribute (would double the tooltip)");
  assert.match(source, /label: string;/, "label is a required prop");

  // S1 (Phase 2c): the tooltip is a **hover-only** affordance driven by
  // `hoverOpen`. Radix opens a Tooltip on keyboard focus, which left a tooltip
  // open after a dialog closed (focus returned to the gear) — its
  // `DismissableLayer` then prevented the next Escape's default, so the shell
  // needed two presses. Controlled `open` + no `onOpenChange` means Radix's
  // own focus / pointer handlers cannot open it: only our pointer handlers do.
  assert.match(source, /const \[hoverOpen, setHoverOpen\] = React\.useState\(false\)/, "hover state");
  assert.match(source, /<Tooltip open=\{hoverOpen\}>/, "controlled Radix Tooltip (no internal open state)");
  assert.doesNotMatch(source, /onOpenChange=/, "Radix handlers (focus) must not drive the open state");
  assert.match(source, /onPointerEnter=\{\(event\) => \{/, "opens on pointer enter");
  assert.match(source, /if \(!showTooltip \|\| event\.pointerType === "touch"\) return;/, "touch never opens it");
  assert.match(source, /openTimerRef\.current = setTimeout\(\(\) => \{[\s\S]*?\}, TOOLTIP_DELAY_MS\);/, "keeps the shared tooltip delay");
  for (const closer of ["onPointerLeave", "onPointerDown", "onClick"]) {
    assert.ok(source.includes(`${closer}={(event) => {`), `${closer} closes the tooltip`);
  }
  assert.doesNotMatch(source, /onFocus=/, "keyboard focus never opens the tooltip");
  // Inside a modal the tooltip is the top DismissableLayer and would swallow
  // Escape: it forwards the key to the enclosing dialog instead.
  assert.match(source, /const dialogEscape = useDialogEscape\(\);/, "reads the enclosing dialog's Escape forwarder");
  assert.match(source, /onEscapeKeyDown=\{\(event\) => \{/, "tooltip content handles Escape");
  // Escape always dismisses the hover tooltip (Radix's own `onDismiss` only
  // calls `setOpen(false)`, a no-op while `open` is controlled by `hoverOpen`).
  assert.match(source, /onEscapeKeyDown=\{\(event\) => \{\s+\/\/[^\n]*\n(?:\s+\/\/[^\n]*\n)*\s+setHoverOpen\(false\);/, "Escape closes the hover tooltip");
  assert.match(source, /setHoverOpen\(false\);\s+\/\/[^\n]*\n(?:\s+\/\/[^\n]*\n)*\s+if \(!dialogEscape\) return;/, "outside a dialog Radix keeps handling the key");
  assert.match(source, /event\.preventDefault\(\);\s+dialogEscape\.closeFromTooltip\(\);/, "closes the dialog on the same Escape inside a modal");
  // Controlled open reports `data-state="instant-open"` (Radix only sets
  // `delayed-open` for its own timer), so the fade/zoom classes cover it.
  assert.match(source, /data-\[state=instant-open\]:animate-in data-\[state=instant-open\]:fade-in-0 data-\[state=instant-open\]:zoom-in-95/);
});

test("Btn: shadcn Button variants for the few real text actions", () => {
  const source = componentSource("kit/Btn.tsx");
  assert.match(source, /from "@\/components\/ui\/button"/);
  assert.match(source, /export \{ Button, buttonVariants \}/, "re-exports the shadcn primitives");
  assert.match(source, /variant = "secondary"/);
  assert.match(source, /size = "sm"/);
  assert.match(source, /data-kit="btn"/, "kit hit-box hook");
});

test("AppDialog: explicit aria-modal (Radix omits it), labelled/described, busy-safe dismiss + Escape rules", () => {
  const source = componentSource("kit/Dialog.tsx");
  assert.match(source, /from "@\/components\/ui\/dialog"/, "built on the shadcn Dialog");
  // Radix Dialog sets role="dialog" but NOT aria-modal; the shell's Escape
  // handlers query `[aria-modal="true"]`, so the wrapper passes it explicitly.
  assert.match(source, /role="dialog"/);
  assert.match(source, /aria-modal="true"/, "explicit aria-modal for the shell Escape shield");
  assert.match(source, /aria-labelledby=\{titleId\}/);
  assert.match(source, /aria-describedby=\{descriptionId\}/);
  assert.match(source, /showCloseButton=\{false\}/, "close control is our IconButton");
  // Every dismiss path (Escape, outside click, close button, tooltip forward)
  // is gated by `dialogDismissAllowed({ busy, reason })`.
  assert.match(source, /const requestClose = React\.useCallback\(\s+\(reason: DialogDismissReason\) => \{\s+if \(dialogDismissAllowed\(\{ busy, reason \}\)\) onOpenChange\(false\);/, "one busy-gated close funnel");
  assert.match(source, /closeFromTooltip: \(\) => requestClose\("escape"\)/, "tooltip Escape forwards through the same funnel");
  assert.match(source, /if \(!next && !dialogDismissAllowed\(\{ busy, reason: "escape" \}\)\) return;/, "Radix dismiss path is busy-gated too");
  assert.match(source, /dialogDismissAllowed\(\{ busy, reason: "outside" \}\)/, "outside click is busy-gated");
  assert.match(source, /onClick=\{\(\) => requestClose\("close"\)\}/, "close button is busy-gated");
  // Phase 2c: Escape never closes while a text field / native <select> owns it.
  assert.match(source, /if \(ownsEscape\(event\.target\) \|\| !dialogDismissAllowed\(\{ busy, reason: "escape" \}\)\) \{\s+event\.preventDefault\(\);/, "input/select Escape rule");
  assert.match(source, /const ESCAPE_OWNER = \/\^\(input\|textarea\|select\)\$\/i;/, "same element set the hand-written dialogs checked");
  // The close control is the kit IconButton with a labelled tooltip.
  assert.match(source, /label=\{closeLabel\}/);
  assert.match(source, /tooltip=\{`\$\{closeLabel\} \(Esc\)`\}/);
  assert.match(source, /icon=\{<X \/>\}/, "close icon is lucide X");
  assert.match(source, /import \{ X \} from "lucide-react"/);
  assert.doesNotMatch(source, /FOCUSABLE_SELECTOR|addEventListener\("keydown"/, "focus trap + Escape come from Radix, not hand-written code");
});

test("KitMenu: Radix DropdownMenu keeps menu semantics + the onOpenChange contract", () => {
  const source = componentSource("kit/Menu.tsx");
  assert.match(source, /from "@\/components\/ui\/dropdown-menu"/);
  assert.match(source, /aria-haspopup="menu"/);
  assert.match(source, /aria-expanded=\{open\}/);
  assert.match(source, /role="menuitem"/, "items are documented as role=menuitem");
  assert.match(source, /onOpenChange\?: \(open: boolean\) => void/, "same callback contract as components/Menu.tsx");
  assert.match(source, /children\(close\)/, "render prop closes the menu");
  // The trigger is the kit `Btn`, so the 30px desktop / ≥40px touch box comes
  // from `[data-kit="btn"]`; the panel keeps the 10px viewport gap every
  // selector menu uses (`POPOVER_VIEWPORT_MARGIN`).
  assert.match(source, /import \{ Btn \} from "\.\/Btn\.tsx"/, "trigger is the kit Btn");
  assert.match(source, /<DropdownMenuTrigger asChild>\s*<Btn/, "Btn composes with the Radix trigger");
  assert.match(source, /collisionPadding=\{10\}/, "10px viewport gap");
  // `KitMenuItem` is the shadcn item that carries the current-choice markers.
  assert.match(source, /<DropdownMenuItem\b/, "items are shadcn DropdownMenuItem");
  assert.match(source, /aria-current=\{current \? "true" : undefined\}/);
  assert.match(source, /data-active=\{active \? "true" : undefined\}/);
});

test("kit hit boxes keep the shell geometry (30px desktop / >=40px touch)", () => {
  const css = read("./styles.css");
  assert.match(css, /\[data-kit="icon-btn"\]\s*\{\s*width:\s*30px;\s*height:\s*30px;\s*\}/, "30px icon button");
  assert.match(css, /\[data-kit="btn"\]\s*\{\s*min-height:\s*30px;\s*\}/, "30px text button");
  // Inside the existing ≤820px touch-target block: both the kit icon button and
  // the kit text button step up to the ≥40px touch targets.
  const touch =
    /@media \(max-width: 820px\) \{[\s\S]*?\/\* Touch targets: ≥40px[\s\S]*?\[data-kit="icon-btn"\]\s*\{\s*width:\s*40px;\s*height:\s*40px;\s*\}[\s\S]*?\[data-kit="btn"\]\s*\{\s*min-height:\s*40px;\s*\}/;
  assert.match(css, touch, "≥40px kit touch targets ≤820px");

  // The sidebar gear is an icon-only kit button whose muted colour is Tailwind
  // now (`text-muted-foreground` in `Sidebar.tsx`): the old
  // `.sidebar-settings-btn` / `.sidebar-settings-label` rules are gone, so no
  // full-width text-button layout can come back and the 30px / 40px hit box
  // stays owned by `[data-kit="icon-btn"]`.
  assert.doesNotMatch(css, /\.sidebar-settings-btn/, ".sidebar-settings-btn rule removed (Tailwind now)");
  assert.doesNotMatch(css, /\.sidebar-settings-label/, "dead gear text-label rule removed");
  const sidebar = componentSource("Sidebar.tsx");
  assert.match(sidebar, /className="text-muted-foreground hover:text-foreground"/, "gear keeps its muted colour");
  assert.doesNotMatch(sidebar, /w-full|justify-start/, "gear is not stretched into a full-width row");

  // Menu items (`components/Menu.tsx` + `kit/Menu.tsx`) keep the ≥40px touch
  // target inside the same ≤820px block; the trigger gets its box from
  // `[data-kit="btn"]` above.
  assert.match(css, /@media \(max-width: 820px\) \{[\s\S]*?\.kit-menu-item\s*\{\s*min-height:\s*40px;\s*\}/, "40px menu rows ≤820px");
});

test("floating layers (tooltip / menu content) stack above every shell layer", () => {
  const css = read("./styles.css");
  const ruleStart = css.indexOf('[data-slot="tooltip-content"]');
  assert.ok(ruleStart >= 0, "tooltip-content z-index rule missing");
  const ruleEnd = css.indexOf("}", ruleStart);
  const floatingBlock = css.slice(ruleStart, ruleEnd);
  const zMatch = /z-index:\s*(\d+)\s*;/.exec(floatingBlock);
  assert.ok(zMatch, "floating layer rule must set a z-index");
  const floatingZ = Number(zMatch[1]);
  assert.ok(floatingZ >= 90, `tooltip/menu z-index must be >= 90 (got ${floatingZ})`);
  // The same rule covers the other portaled surfaces KitMenu / Popover / Select use.
  for (const slot of ["dropdown-menu-content", "popover-content", "select-content"]) {
    assert.ok(floatingBlock.includes(`[data-slot="${slot}"]`), `floating-layer rule covers ${slot}`);
  }
  const zOf = (pattern: RegExp, label: string): number => {
    const match = pattern.exec(css);
    assert.ok(match, `missing z-index for ${label}`);
    return Number(match[1]);
  };
  // Every host layer a tooltip can be opened over stays below the floating layer:
  // sidebar drawer (60), right dock sheet (65), modal layer (70: the portaled
  // Radix dialog overlay/content `AppDialog` renders — the hand-written
  // `.modal-backdrop` of `ImportDialog` is gone since Phase 2c-2). The legacy
  // `.toasts` layer is gone (sonner renders toasts inline with its own z-index).
  const hostLayers: [string, RegExp][] = [
    ["sidebar drawer", /\.sidebar\s*\{[^}]*z-index:\s*(\d+)/],
    ["right dock sheet", /\.right-panel\s*\{[^}]*z-index:\s*(\d+)/],
  ];
  assert.doesNotMatch(css, /\.toasts\s*\{/, "legacy .toasts container rule removed (sonner)");
  assert.doesNotMatch(css, /\.modal-backdrop\s*\{/, "hand-written .modal-backdrop layer removed (AppDialog now)");
  // `AppDialog` takes the modal layer, not the preset's layered `z-50`.
  const dialogRule = /\[data-slot="dialog-overlay"\],\s*\n\[data-slot="dialog-content"\] \{\s*z-index:\s*(\d+);/.exec(css);
  assert.ok(dialogRule, "dialog overlay/content z-index rule missing");
  const dialogZ = Number(dialogRule[1]);
  const drawerZ = zOf(/\.sidebar\s*\{[^}]*z-index:\s*(\d+)/, "sidebar drawer");
  const dockZ = zOf(/\.right-panel\s*\{[^}]*z-index:\s*(\d+)/, "right dock sheet");
  assert.ok(dialogZ > drawerZ && dialogZ > dockZ, `dialog z-index ${dialogZ} must beat the drawer ${drawerZ} and the dock sheet ${dockZ}`);
  assert.ok(floatingZ > dialogZ, `tooltip z-index ${floatingZ} must beat the dialog layer ${dialogZ}`);
  for (const [label, pattern] of hostLayers) {
    const hostZ = zOf(pattern, label);
    assert.ok(floatingZ > hostZ, `floating z-index ${floatingZ} must beat ${label} z-index ${hostZ}`);
  }
});

// ---------------------------------------------------------------------------
// Toast bridge: sonner replaces the hand-written list
// ---------------------------------------------------------------------------

test("toast bridge: sonner Toaster replaces the hand-written toast list", () => {
  const bridge = componentSource("Toasts.tsx");
  assert.match(bridge, /from "sonner"/, "uses sonner's toast API");
  assert.match(bridge, /export type \{ Toast, ToastKind \}/, "Toast / ToastKind stay exported");
  assert.match(bridge, /sonner\[variant\]\(text, \{ id: key, duration: toastDurationMs\(kind\) \}\)/, "dedupe id + per-kind duration");
  const bridgeCode = bridge.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(bridgeCode, /className="toasts"|role="status"/, "hand-written toast container removed");

  const app = read("./App.tsx");
  assert.doesNotMatch(app, /<Toasts /, "App no longer renders the old toast list");
  assert.match(app, /showToast\(kind, text, key\)/, "App pushes through the bridge");
  assert.match(
    app,
    /isDuplicateToast\(toastSeenRef\.current\.get\(key\), now, TOAST_DEDUPE_MS\)/,
    "TOAST_DEDUPE_MS dedupe window unchanged",
  );
  assert.match(app, /TOAST_DURATION_MS\[kind\]/, "dedupe key lifetime follows the toast duration");

  const main = read("./main.tsx");
  assert.match(main, /from "@\/components\/ui\/sonner"/);
  assert.match(main, /<Toaster\s/, "<Toaster /> mounted once by the shell");
  assert.match(main, /position="bottom-right"/, "keeps the old bottom-right corner");
  assert.match(main, /closeButton/, "dismiss button parity with the old .toast-close");
  assert.match(main, /<TooltipProvider delayDuration=\{TOOLTIP_DELAY_MS\}>/, "one tooltip provider for every IconButton");

  // The host owns `toastOptions`; the preset's dead `cn-toast` class map is gone
  // from `ui/sonner.tsx` so `main.tsx` cannot silently replace it.
  const sonnerUi = read("./components/ui/sonner.tsx")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(sonnerUi, /cn-toast|toastOptions|classNames/, "ui/sonner.tsx does not keep a dead toastOptions map");
  assert.match(
    main,
    /toastOptions=\{\{ closeButtonAriaLabel: "Dismiss notification" \}\}/,
    "host toastOptions carries the dismiss label",
  );
});

// ---------------------------------------------------------------------------
// Migrated surfaces: every key click point is on the kit
// ---------------------------------------------------------------------------

test("key click points use IconButton / Btn and no legacy .btn/.icon-btn classes remain", () => {
  const sidebar = componentSource("Sidebar.tsx");
  assert.match(sidebar, /<IconButton/, "sidebar footer gear is an IconButton");
  assert.match(sidebar, /label="Settings"/);

  const header = componentSource("Header.tsx");
  for (const label of ["Open sidebar", "Import session", "Start CLI", "Close session"]) {
    assert.ok(header.includes(`label="${label}"`), `Header has an icon button labelled ${label}`);
  }
  assert.match(header, /import \{[^}]*\}\s*from "lucide-react"/, "Header icons come from lucide-react");
  assert.match(header, /className="menu-btn"/, "narrow drawer toggle keeps its CSS hook");

  const mainView = componentSource("MainView.tsx");
  assert.match(mainView, /<IconButton/, "main-view drawer toggle is an IconButton");
  assert.match(mainView, /<Btn/, "Back to session is a kit Btn");
  assert.match(mainView, /aria-label=\{MAIN_VIEW_BACK_LABEL\}/, "label contract kept");

  for (const file of ["ImportDialog.tsx", "RightPanel.tsx"] as const) {
    assert.match(componentSource(file), /<IconButton/, `${file} has an icon-button action`);
  }
  assert.ok(componentSource("RightPanel.tsx").includes('label="Close panel"'), "RightPanel close label is Close panel");
  // Phase 2c: the three dialogs get their close IconButton from the kit
  // `AppDialog`, which takes the accessible name as `closeLabel`.
  assert.match(componentSource("SettingsDialog.tsx"), /<AppDialog/, "SettingsDialog uses AppDialog");
  assert.match(componentSource("SettingsDialog.tsx"), /closeLabel="Close settings"/, "settings close label kept");
  assert.match(componentSource("StartCliDialog.tsx"), /<AppDialog/, "StartCliDialog uses AppDialog");
  assert.match(componentSource("StartCliDialog.tsx"), /closeLabel="Close"/, "start CLI close label kept");
  assert.match(componentSource("ImportDialog.tsx"), /<AppDialog/, "ImportDialog uses AppDialog (2c-2)");
  assert.match(componentSource("ImportDialog.tsx"), /closeLabel="Close"/, "import close label kept");
  assert.match(componentSource("ImportDialog.tsx"), /label="Refresh saved sessions"/, "refresh is an icon button");
  assert.match(componentSource("ImportDialog.tsx"), /disabled=\{busy\}/, "busy still disables the icon buttons");

  const composer = componentSource("Composer.tsx");
  assert.match(composer, /<IconButton/, "composer actions are IconButtons");
  assert.match(composer, /label="Attach images"/);
  assert.match(composer, /label=\{sending \? sendingLabel : "Send"\}/, "send keeps its dynamic aria-label");
  assert.match(composer, /variant="destructive"/, "stop uses the destructive variant");
  assert.match(composer, /className="composer-send"/, "send keeps its mobile min-width hook");
  assert.match(composer, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/, "send keeps textarea focus on touch");

  // No page component still paints a legacy `.btn` / `.icon-btn` variant.
  const legacy = /\b(?:btn-(?:ghost|primary|danger-ghost|icon|sm|block)|icon-btn)\b/;
  for (const { path, source } of componentSources) {
    if (path.startsWith("kit/")) continue;
    assert.doesNotMatch(source, legacy, `${path} still uses a legacy button class`);
  }
});
