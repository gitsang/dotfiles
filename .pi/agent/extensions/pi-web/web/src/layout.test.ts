import { test } from "node:test";
import assert from "node:assert/strict";

import type { StorageLike } from "./drafts.ts";
import {
  CHAT_BOUNDS,
  CHAT_COLUMN_GUTTER,
  DEFAULT_CHAT_WIDTH,
  DEFAULT_LAYOUT,
  DEFAULT_SIDEBAR_WIDTH,
  LAYOUT_STORAGE_KEY,
  MAX_CHAT_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_CHAT_WIDTH,
  MIN_SIDEBAR_WIDTH,
  RESIZE_KEY_STEP,
  SIDEBAR_BOUNDS,
  applyLayoutVariables,
  chatWidthBounds,
  clampChatWidth,
  clampSidebarWidth,
  clampWidth,
  dragResizeWidth,
  isDefaultLayout,
  keyboardResizeWidth,
  layoutCssVariables,
  normalizeLayout,
  parseLayout,
  persistLayout,
  readLayout,
  serializeLayout,
  type LayoutStyleTarget,
} from "./layout.ts";

class MemoryStorage implements StorageLike {
  readonly data = new Map<string, string>();
  failWrites = false;
  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.delete(key);
  }
}

class MemoryStyle implements LayoutStyleTarget {
  readonly props = new Map<string, string>();
  setProperty(property: string, value: string): void {
    this.props.set(property, value);
  }
}

test("clampWidth: bounds are inclusive and a non-finite value falls back to the minimum", () => {
  assert.equal(clampWidth(300, SIDEBAR_BOUNDS), 300);
  assert.equal(clampWidth(50, SIDEBAR_BOUNDS), MIN_SIDEBAR_WIDTH);
  assert.equal(clampWidth(9999, SIDEBAR_BOUNDS), MAX_SIDEBAR_WIDTH);
  assert.equal(clampWidth(MIN_CHAT_WIDTH, CHAT_BOUNDS), MIN_CHAT_WIDTH);
  assert.equal(clampWidth(Number.NaN, SIDEBAR_BOUNDS), MIN_SIDEBAR_WIDTH);
  assert.equal(clampWidth(Number.POSITIVE_INFINITY, SIDEBAR_BOUNDS), MIN_SIDEBAR_WIDTH);
  assert.equal(clampWidth(333.6, SIDEBAR_BOUNDS), 334);
  // An inverted range must still be usable (min wins over max).
  assert.equal(clampWidth(400, { min: 500, max: 200 }), 500);
});

test("clampSidebarWidth / clampChatWidth keep the ranges the resizers advertise", () => {
  assert.equal(clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(clampSidebarWidth(100), MIN_SIDEBAR_WIDTH);
  assert.equal(clampSidebarWidth(1000), MAX_SIDEBAR_WIDTH);
  assert.equal(clampChatWidth(DEFAULT_CHAT_WIDTH), DEFAULT_CHAT_WIDTH);
  assert.equal(clampChatWidth(100), MIN_CHAT_WIDTH);
  assert.equal(clampChatWidth(100_000), MAX_CHAT_WIDTH);
});

test("parseLayout: missing, empty, corrupt and partial values fall back per field", () => {
  assert.deepEqual(parseLayout(null), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout(""), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout("{not json"), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout("[1,2,3]"), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout('"sidebar"'), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout("{}"), DEFAULT_LAYOUT);

  assert.deepEqual(parseLayout(JSON.stringify({ sidebarWidth: 420 })), {
    sidebarWidth: 420,
    chatWidth: DEFAULT_CHAT_WIDTH,
  });
  assert.deepEqual(parseLayout(JSON.stringify({ chatWidth: 1100 })), {
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    chatWidth: 1100,
  });
  // Out-of-range and wrong-typed values are clamped / replaced, never trusted.
  assert.deepEqual(parseLayout(JSON.stringify({ sidebarWidth: 5000, chatWidth: 10 })), {
    sidebarWidth: MAX_SIDEBAR_WIDTH,
    chatWidth: MIN_CHAT_WIDTH,
  });
  assert.deepEqual(parseLayout(JSON.stringify({ sidebarWidth: "nope", chatWidth: null })), DEFAULT_LAYOUT);
  // Numeric strings are accepted (a hand-edited localStorage entry).
  assert.deepEqual(parseLayout(JSON.stringify({ sidebarWidth: "380", chatWidth: "1024" })), {
    sidebarWidth: 380,
    chatWidth: 1024,
  });
});

test("normalizeLayout / serializeLayout: round-trip, clamping and defaults", () => {
  const prefs = { sidebarWidth: 380, chatWidth: 1280 };
  const raw = serializeLayout(prefs);
  assert.equal(raw, JSON.stringify(prefs));
  assert.deepEqual(parseLayout(raw), prefs);
  assert.deepEqual(normalizeLayout(prefs), prefs);
  assert.deepEqual(normalizeLayout(undefined), DEFAULT_LAYOUT);
  assert.deepEqual(normalizeLayout({ sidebarWidth: 1, chatWidth: 99999 }), {
    sidebarWidth: MIN_SIDEBAR_WIDTH,
    chatWidth: MAX_CHAT_WIDTH,
  });
  assert.equal(isDefaultLayout(DEFAULT_LAYOUT), true);
  assert.equal(isDefaultLayout(prefs), false);
  assert.equal(isDefaultLayout({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH, chatWidth: 1000 }), false);
});

test("readLayout / persistLayout: defaults are stored as an absent key, custom values round-trip", () => {
  const storage = new MemoryStorage();
  assert.deepEqual(readLayout(storage), DEFAULT_LAYOUT);
  assert.deepEqual(readLayout(null), DEFAULT_LAYOUT);

  persistLayout({ sidebarWidth: 420, chatWidth: 1100 }, storage);
  assert.equal(storage.getItem(LAYOUT_STORAGE_KEY), JSON.stringify({ sidebarWidth: 420, chatWidth: 1100 }));
  assert.deepEqual(readLayout(storage), { sidebarWidth: 420, chatWidth: 1100 });

  // Back to defaults -> the entry is dropped instead of storing the defaults.
  persistLayout({ ...DEFAULT_LAYOUT }, storage);
  assert.equal(storage.getItem(LAYOUT_STORAGE_KEY), null);
  assert.deepEqual(readLayout(storage), DEFAULT_LAYOUT);

  // Values are clamped on the way in.
  persistLayout({ sidebarWidth: 9999, chatWidth: 1 }, storage);
  assert.deepEqual(readLayout(storage), { sidebarWidth: MAX_SIDEBAR_WIDTH, chatWidth: MIN_CHAT_WIDTH });
});

test("readLayout / persistLayout: unavailable or failing storage degrades to defaults", () => {
  const storage = new MemoryStorage();
  storage.failWrites = true;
  assert.doesNotThrow(() => persistLayout({ sidebarWidth: 420, chatWidth: 1000 }, storage));
  assert.equal(storage.getItem(LAYOUT_STORAGE_KEY), null);
  assert.deepEqual(readLayout(storage), DEFAULT_LAYOUT);
  persistLayout({ sidebarWidth: 420, chatWidth: 1000 }, null);
});

test("layoutCssVariables / applyLayoutVariables drive the shell columns", () => {
  assert.deepEqual(layoutCssVariables({ sidebarWidth: 360, chatWidth: 1040 }), {
    "--sidebar-w": "360px",
    "--chat-w": "1040px",
  });

  const style = new MemoryStyle();
  applyLayoutVariables({ sidebarWidth: 260, chatWidth: 700 }, style);
  assert.equal(style.props.get("--sidebar-w"), "260px");
  assert.equal(style.props.get("--chat-w"), "700px");
  assert.doesNotThrow(() => applyLayoutVariables(DEFAULT_LAYOUT, null));
});

test("dragResizeWidth: sidebar follows the pointer, the centered chat column scales 2x", () => {
  const sidebar = SIDEBAR_BOUNDS;
  // Sidebar: the handle IS the column edge -> 1px of travel = 1px of width.
  assert.equal(dragResizeWidth({ startWidth: 300, startX: 300, x: 380, bounds: sidebar }), 380);
  assert.equal(dragResizeWidth({ startWidth: 300, startX: 300, x: 220, bounds: sidebar }), 220);
  assert.equal(dragResizeWidth({ startWidth: 300, startX: 300, x: 0, bounds: sidebar }), MIN_SIDEBAR_WIDTH);
  assert.equal(dragResizeWidth({ startWidth: 300, startX: 300, x: 2000, bounds: sidebar }), MAX_SIDEBAR_WIDTH);
  // No movement / bad coordinates -> the starting width, unchanged.
  assert.equal(dragResizeWidth({ startWidth: 300, startX: 300, x: 300, bounds: sidebar }), 300);
  assert.equal(dragResizeWidth({ startWidth: 300, startX: Number.NaN, x: 400, bounds: sidebar }), 300);

  // Chat column: centered, so the handle travels half the width change.
  const chat = CHAT_BOUNDS;
  assert.equal(dragResizeWidth({ startWidth: 920, startX: 600, x: 660, bounds: chat, scale: 2 }), 1040);
  assert.equal(dragResizeWidth({ startWidth: 920, startX: 600, x: 540, bounds: chat, scale: 2 }), 800);
  assert.equal(dragResizeWidth({ startWidth: 400, startX: 600, x: 0, bounds: chat, scale: 2 }), MIN_CHAT_WIDTH);
  assert.equal(dragResizeWidth({ startWidth: 900, startX: 0, x: 5000, bounds: chat, scale: 2 }), MAX_CHAT_WIDTH);
});

test("keyboardResizeWidth: arrows nudge, Home/End jump to the bounds, other keys are ignored", () => {
  const bounds = SIDEBAR_BOUNDS;
  assert.equal(keyboardResizeWidth({ current: 300, key: "ArrowRight", bounds }), 300 + RESIZE_KEY_STEP);
  assert.equal(keyboardResizeWidth({ current: 300, key: "ArrowLeft", bounds }), 300 - RESIZE_KEY_STEP);
  assert.equal(keyboardResizeWidth({ current: MIN_SIDEBAR_WIDTH + 4, key: "ArrowLeft", bounds }), MIN_SIDEBAR_WIDTH);
  assert.equal(keyboardResizeWidth({ current: MAX_SIDEBAR_WIDTH - 4, key: "ArrowRight", bounds }), MAX_SIDEBAR_WIDTH);
  assert.equal(keyboardResizeWidth({ current: 300, key: "Home", bounds }), MIN_SIDEBAR_WIDTH);
  assert.equal(keyboardResizeWidth({ current: 300, key: "End", bounds }), MAX_SIDEBAR_WIDTH);
  assert.equal(keyboardResizeWidth({ current: 300, key: "Enter", bounds }), null);
  assert.equal(keyboardResizeWidth({ current: 300, key: "a", bounds }), null);
  // Chat column: the nudge is scaled like the drag, so the handle moves the same distance.
  assert.equal(keyboardResizeWidth({ current: 920, key: "ArrowRight", bounds: CHAT_BOUNDS, scale: 2 }), 920 + 32);
  assert.equal(keyboardResizeWidth({ current: 920, key: "ArrowLeft", bounds: CHAT_BOUNDS, step: 20, scale: 2 }), 880);
});

test("chatWidthBounds: the main area caps the hard chat maximum", () => {
  assert.deepEqual(chatWidthBounds(4000), { min: MIN_CHAT_WIDTH, max: MAX_CHAT_WIDTH });
  assert.deepEqual(chatWidthBounds(1100), { min: MIN_CHAT_WIDTH, max: 1100 });
  assert.deepEqual(chatWidthBounds(120.7), { min: MIN_CHAT_WIDTH, max: MIN_CHAT_WIDTH });
  assert.deepEqual(chatWidthBounds(Number.NaN), { min: MIN_CHAT_WIDTH, max: MAX_CHAT_WIDTH });
  // The gutter reserved next to the rail is what App subtracts from the main area.
  assert.ok(CHAT_COLUMN_GUTTER >= 34 && CHAT_COLUMN_GUTTER < 80);
});
