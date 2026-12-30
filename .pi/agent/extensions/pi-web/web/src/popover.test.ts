/**
 * Popover placement contract: an opened `.menu-pop` must stay inside the
 * viewport horizontally. `fitPopoverLeft` is the pure math `Menu.tsx` applies
 * after measuring; the stylesheet assertions pin the CSS it relies on (the
 * `.menu` anchor is the popover's containing block, the popover is anchored
 * with `right: 0`, and its width is bounded by the viewport).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { POPOVER_VIEWPORT_MARGIN, fitPopoverLeft } from "./popover.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("popover CSS contract: .menu anchors .menu-pop and its width is viewport-bounded", () => {
  // The clamp offsets an inline `left` against the `.menu` box → it must stay
  // the popover's containing block.
  assert.match(css, /\.menu\s*\{[^}]*position:\s*relative\s*;/, ".menu must be the positioned anchor");
  assert.match(css, /\.menu-pop\s*\{[^}]*position:\s*absolute\s*;/, ".menu-pop must be absolutely positioned");
  // Default placement: flush with the chip's right edge (desktop layout).
  assert.match(css, /\.menu-pop\s*\{[^}]*right:\s*0\s*;/, ".menu-pop must default to right: 0");
  // The popover can never be wider than the viewport (86vw on narrow screens,
  // so ≈ 7vw of breathing room either side) — no horizontal shrink in JS.
  assert.match(css, /\.menu-pop\s*\{[^}]*max-width:\s*min\(340px,\s*86vw\)\s*;/, ".menu-pop max-width");
  // Narrow layout: the header controls are left-justified, which is what puts a
  // chip at the left edge and needs the clamp in the first place.
  const narrow = /@media\s*\(max-width:\s*820px\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(narrow, "narrow @media block missing");
  assert.match(narrow[1], /\.header-controls\s*\{[^}]*justify-content:\s*flex-start\s*;/, "narrow header-controls");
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
