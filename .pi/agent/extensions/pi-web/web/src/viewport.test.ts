import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_HEIGHT_VAR,
  KEYBOARD_MIN_INSET_PX,
  KEYBOARD_OPEN_CLASS,
  MOBILE_LAYOUT_QUERY,
  computeViewportAdjustment,
} from "./viewport.ts";

test("viewport constants stay in sync with the stylesheet contract", () => {
  assert.equal(MOBILE_LAYOUT_QUERY, "(max-width: 820px)");
  assert.equal(APP_HEIGHT_VAR, "--app-h");
  assert.equal(KEYBOARD_OPEN_CLASS, "keyboard-open");
  assert.equal(KEYBOARD_MIN_INSET_PX, 120);
});

test("computeViewportAdjustment: no adjustment on desktop or without visualViewport", () => {
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 900, visualHeight: 500, mobileLayout: false }), {
    appHeight: null,
    keyboardOpen: false,
  });
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: null, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
});

test("computeViewportAdjustment: keyboard opens → the shell follows visualViewport height", () => {
  // iPhone 390x844 with the soft keyboard (~336px) open.
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: 508, mobileLayout: true }), {
    appHeight: 508,
    keyboardOpen: true,
  });
  // Fractional visualViewport heights are rounded to whole pixels.
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: 507.6, mobileLayout: true }), {
    appHeight: 508,
    keyboardOpen: true,
  });
});

test("computeViewportAdjustment: small differences (URL bar / toolbar) are not a keyboard", () => {
  // 60px inset: browser chrome settling.
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: 784, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
  // Exactly at the threshold counts as open.
  assert.deepEqual(
    computeViewportAdjustment({ layoutHeight: 844, visualHeight: 844 - KEYBOARD_MIN_INSET_PX, mobileLayout: true }),
    { appHeight: 844 - KEYBOARD_MIN_INSET_PX, keyboardOpen: true },
  );
  // One pixel short of it does not.
  assert.deepEqual(
    computeViewportAdjustment({ layoutHeight: 844, visualHeight: 844 - KEYBOARD_MIN_INSET_PX + 1, mobileLayout: true }),
    { appHeight: null, keyboardOpen: false },
  );
});

test("computeViewportAdjustment: visualViewport larger than layout (zoomed out) is ignored", () => {
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: 900, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
});

test("computeViewportAdjustment: unusable metrics fall back to the CSS default", () => {
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 0, visualHeight: 500, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: Number.NaN, visualHeight: 500, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
  assert.deepEqual(computeViewportAdjustment({ layoutHeight: 844, visualHeight: -1, mobileLayout: true }), {
    appHeight: null,
    keyboardOpen: false,
  });
});
