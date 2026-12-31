/**
 * Popover placement contract. `fitPopoverLeft` is the pure math the hand-written
 * dropdown used to keep an opened `.menu-pop` inside the viewport; the selector
 * menus were moved onto portaled Radix surfaces (`components/Menu.tsx` — the
 * filtered picker — is a `Popover` hosting cmdk `Command`, the unfiltered
 * `ThinkingMenu` is the kit `KitMenu` / `DropdownMenu`), so the panels are
 * placed by Popper (flip + collision padding) and `fitPopoverLeft` is no longer
 * wired into any component. The pure function and its tests stay (it is still
 * the documented placement rule for a hand-measured popover, and
 * `POPOVER_VIEWPORT_MARGIN` is the 10px gap both panels pass as
 * `collisionPadding`), while the CSS contract now pins the absence of the old
 * anchor rules and the Escape shield's `[role="menu"]` probe.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { POPOVER_VIEWPORT_MARGIN, fitPopoverLeft } from "./popover.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const menuSource = readFileSync(new URL("./components/Menu.tsx", import.meta.url), "utf8");
/** The component code without comments (the docstring names the retired helper). */
const menuCode = menuSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const kitMenuCode = readFileSync(new URL("./components/kit/Menu.tsx", import.meta.url), "utf8");
const appSource = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
/** Shell source without comments (the docstrings name the retired probe). */
const appCode = appSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("menu popover contract: a portaled Radix Popover replaces the hand-measured .menu-pop", () => {
  // `Menu.tsx` renders a Radix Popover (portal → Popper collision handling).
  assert.match(menuCode, /from "@\/components\/ui\/popover"/, "Menu wraps the shadcn Popover");
  assert.match(menuCode, /<PopoverContent/, "the panel is portaled PopoverContent");
  assert.match(menuCode, /role="group"/, "the filtered panel is a labelled group (cmdk owns combobox/listbox)");
  assert.doesNotMatch(menuCode, /from "@\/components\/ui\/popover"[\s\S]*role="menu"/, "a combobox never sits inside role=menu");
  assert.match(menuCode, /aria-haspopup="menu"/, "trigger advertises the menu");
  assert.match(menuCode, /aria-expanded=\{open\}/, "trigger exposes its state");
  assert.match(menuCode, /collisionPadding=\{10\}/, "10px viewport gap (POPOVER_VIEWPORT_MARGIN)");
  assert.equal(POPOVER_VIEWPORT_MARGIN, 10);
  // The filtered panel's body is cmdk (shadcn's Combobox recipe), not hand-drawn
  // `role="menuitem"` buttons; the unfiltered menu is the kit DropdownMenu, and
  // it keeps the same 10px viewport gap.
  assert.match(menuCode, /from "@\/components\/ui\/command"/, "the filtered panel body is cmdk");
  assert.doesNotMatch(menuCode, /role="menuitem"|<button/, "no hand-written menu rows");
  assert.match(kitMenuCode, /from "@\/components\/ui\/dropdown-menu"/, "unfiltered menus are Radix DropdownMenu");
  assert.match(kitMenuCode, /collisionPadding=\{10\}/, "KitMenu keeps the 10px viewport gap too");
  // The hand-measured placement is gone from the component (and thus from the bundle).
  assert.doesNotMatch(menuCode, /fitPopoverLeft|getBoundingClientRect|addEventListener\("resize"/, "no manual measurement");
  // The stylesheet no longer anchors a `.menu-pop`: no absolute panel, no
  // `right: 0` default, no viewport `max-width` clamp (the panel is portaled).
  assert.doesNotMatch(css, /\.menu-pop\s*\{/, ".menu-pop rules removed");
  assert.doesNotMatch(css, /\.menu-pop\b/, "no .menu-pop selector left");
  assert.doesNotMatch(css, /^\s*\.menu\s*\{/m, ".menu anchor removed");
  assert.doesNotMatch(css, /\.menu-trigger\b/, "chip trigger rules removed");
  // Narrow layout: the header controls are still left-justified there (that is
  // what used to put a chip at the left edge).
  const narrow = /@media\s*\(max-width:\s*820px\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(narrow, "narrow @media block missing");
  assert.match(narrow[1], /\.header-controls\s*\{[^}]*justify-content:\s*flex-start\s*;/, "narrow header-controls");
  // The shell's Escape handlers yield to an open menu / filter picker: the
  // pre-shadcn `.menu-pop` probe became the `[role="menu"],
  // [data-slot="popover-content"], [aria-modal="true"]` shield in both guards.
  assert.doesNotMatch(appCode, /\.menu-pop/, "no .menu-pop probe left in App.tsx");
  assert.match(appCode, /document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)/, "escapeIsFree yields to role=menu");
  assert.match(
    appCode,
    /document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)/,
    "Ctrl+, yields to role=menu",
  );
});

test("fitPopoverLeft: popovers that already fit are left on the stylesheet placement", () => {
  const fits: Parameters<typeof fitPopoverLeft>[0][] = [
    // desktop header (1440): theme chip right-aligned, pop 40..260
    { anchorLeft: 40, popLeft: 40, popWidth: 220, viewportWidth: 1440 },
    // 390px main-view chrome bar: pop 40..260
    { anchorLeft: 175, popLeft: 40.1, popWidth: 220, viewportWidth: 390 },
    // 390px composer model menu: pop 17.7..247.7
    { anchorLeft: 149, popLeft: 17.7, popWidth: 230, viewportWidth: 390 },
    // 390px composer thinking menu: pop 87..317
    { anchorLeft: 254, popLeft: 87, popWidth: 230, viewportWidth: 390 },
    // sub-pixel noise around the margin is not worth an inline style
    { anchorLeft: 10, popLeft: 9.8, popWidth: 220, viewportWidth: 390 },
  ];
  for (const input of fits) {
    assert.equal(fitPopoverLeft(input), null, JSON.stringify(input));
  }
});

test("fitPopoverLeft: a chip at the left edge anchors the popover to the left margin", () => {
  // 390x844 session + empty header: chip 10..95, `right: 0` pop would be -124.7..95.3.
  assert.equal(fitPopoverLeft({ anchorLeft: 10, popLeft: -124.7, popWidth: 220, viewportWidth: 390 }), 0);
  // 320px header: same chip, same default placement → still anchored at 10.
  assert.equal(fitPopoverLeft({ anchorLeft: 10, popLeft: -124.7, popWidth: 220, viewportWidth: 320 }), 0);
  // A chip inset from the left edge: the popover starts at the 10px margin.
  assert.equal(fitPopoverLeft({ anchorLeft: 30, popLeft: -104.7, popWidth: 220, viewportWidth: 390 }), -20);
});

test("fitPopoverLeft: composer / chrome-bar popovers that overflow the left edge are pulled in", () => {
  // 360px model menu: anchor 119, default pop -12.3..217.7 → 10..240.
  assert.equal(fitPopoverLeft({ anchorLeft: 119, popLeft: -12.3, popWidth: 230, viewportWidth: 360 }), -109);
  // 320px model menu: anchor 79, default pop -52.3..177.7 → 10..240.
  assert.equal(fitPopoverLeft({ anchorLeft: 79, popLeft: -52.3, popWidth: 230, viewportWidth: 320 }), -69);
  // 320px main-view chrome bar: chip 105..190, default pop -29.9..190.1 → 10..230.
  assert.equal(fitPopoverLeft({ anchorLeft: 105, popLeft: -29.9, popWidth: 220, viewportWidth: 320 }), -95);
});

test("fitPopoverLeft: a popover crossing the right edge is pulled in, never past the left margin", () => {
  // Chip flush with the right edge (390) → pop 160..380 (10px margin).
  assert.equal(fitPopoverLeft({ anchorLeft: 300, popLeft: 168, popWidth: 220, viewportWidth: 390 }), -140);
  // A popover wider than the viewport is pinned to the left margin.
  assert.equal(
    fitPopoverLeft({ anchorLeft: 100, popLeft: -200, popWidth: 400, viewportWidth: 360 }),
    POPOVER_VIEWPORT_MARGIN - 100,
  );
});

test("fitPopoverLeft: margin is configurable and results are relative to the anchor box", () => {
  // A 4px margin keeps the same placement rule: 390-4-220 = 166 → offset -134.
  assert.equal(
    fitPopoverLeft({ anchorLeft: 300, popLeft: 168, popWidth: 220, viewportWidth: 390, margin: 4 }),
    -134,
  );
  // Offset is always `desiredLeft - anchorLeft` (the anchor box may be anywhere).
  assert.equal(fitPopoverLeft({ anchorLeft: 0, popLeft: -124.7, popWidth: 220, viewportWidth: 390 }), 10);
});
