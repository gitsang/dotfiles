import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_KEYBINDINGS,
  KEYMAP_STORAGE_KEY,
  actionForEvent,
  applyOverride,
  chordFromEvent,
  chordsEqual,
  formatChord,
  formatChords,
  insertNewline,
  isNativeNewlineEvent,
  parseChord,
  parseOverrides,
  primaryChord,
  readTuiBindings,
  resolveKeymap,
  serializeOverrides,
  tuiKeybindings,
  type KeyEventLike,
} from "./keymap.ts";

function ev(key: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { key, ...mods };
}

test("parseChord: TUI chord syntax, aliases and invalid specs", () => {
  assert.deepEqual(parseChord("enter"), { ctrl: false, alt: false, shift: false, meta: false, key: "enter" });
  assert.deepEqual(parseChord("shift+enter"), { ctrl: false, alt: false, shift: true, meta: false, key: "enter" });
  assert.deepEqual(parseChord("ctrl+enter"), { ctrl: true, alt: false, shift: false, meta: false, key: "enter" });
  assert.deepEqual(parseChord("return"), { ctrl: false, alt: false, shift: false, meta: false, key: "enter" });
  assert.deepEqual(parseChord("esc"), { ctrl: false, alt: false, shift: false, meta: false, key: "escape" });
  assert.deepEqual(parseChord("super+enter"), { ctrl: false, alt: false, shift: false, meta: true, key: "enter" });
  assert.deepEqual(parseChord("cmd+enter"), { ctrl: false, alt: false, shift: false, meta: true, key: "enter" });
  assert.deepEqual(parseChord("alt+ctrl+x"), { ctrl: true, alt: true, shift: false, meta: false, key: "x" });
  assert.deepEqual(parseChord(" CTRL + J "), { ctrl: true, alt: false, shift: false, meta: false, key: "j" });
  assert.deepEqual(parseChord("ctrl+j"), { ctrl: true, alt: false, shift: false, meta: false, key: "j" });
  assert.deepEqual(parseChord("f5"), { ctrl: false, alt: false, shift: false, meta: false, key: "f5" });
  assert.deepEqual(parseChord("ctrl++"), { ctrl: true, alt: false, shift: false, meta: false, key: "+" });
  assert.deepEqual(parseChord("?"), { ctrl: false, alt: false, shift: false, meta: false, key: "?" });
  for (const bad of ["", "  ", "ctrl+", "hyper+x", "f13", "ctrl+notakey", "ctrl+shift"]) {
    assert.equal(parseChord(bad), null, `bad spec ${JSON.stringify(bad)}`);
  }
});

test("chordFromEvent: browser keydown normalization (Ctrl+Enter vs Enter vs Shift+Enter)", () => {
  assert.deepEqual(chordFromEvent(ev("Enter")), { ctrl: false, alt: false, shift: false, meta: false, key: "enter" });
  assert.deepEqual(chordFromEvent(ev("Enter", { ctrlKey: true })), { ctrl: true, alt: false, shift: false, meta: false, key: "enter" });
  assert.deepEqual(chordFromEvent(ev("Enter", { shiftKey: true })), { ctrl: false, alt: false, shift: true, meta: false, key: "enter" });
  assert.deepEqual(chordFromEvent(ev("Enter", { metaKey: true })), { ctrl: false, alt: false, shift: false, meta: true, key: "enter" });
  assert.deepEqual(chordFromEvent(ev("j", { ctrlKey: true })), { ctrl: true, alt: false, shift: false, meta: false, key: "j" });
  assert.deepEqual(chordFromEvent(ev("J", { ctrlKey: true, shiftKey: true })), { ctrl: true, alt: false, shift: true, meta: false, key: "j" });
  assert.deepEqual(chordFromEvent(ev("Escape")), { ctrl: false, alt: false, shift: false, meta: false, key: "escape" });
  assert.deepEqual(chordFromEvent(ev(" ")), { ctrl: false, alt: false, shift: false, meta: false, key: "space" });
  assert.deepEqual(chordFromEvent(ev("ArrowUp")), { ctrl: false, alt: false, shift: false, meta: false, key: "up" });
  // Bare modifier keys / dead keys never map to an action.
  for (const key of ["Shift", "Control", "Alt", "Meta", "Dead", "Process", "Unidentified", ""]) {
    assert.equal(chordFromEvent(ev(key)), null, key);
  }
});

test("TUI defaults: Enter sends, Shift+Enter / Ctrl+J insert a newline", () => {
  const bindings = tuiKeybindings(null);
  assert.deepEqual(bindings, DEFAULT_KEYBINDINGS);
  assert.equal(actionForEvent(bindings, ev("Enter")), "submit");
  assert.equal(actionForEvent(bindings, ev("Enter", { shiftKey: true })), "newline");
  assert.equal(actionForEvent(bindings, ev("j", { ctrlKey: true })), "newline");
  assert.equal(actionForEvent(bindings, ev("Escape")), "interrupt");
  assert.equal(actionForEvent(bindings, ev("Enter", { ctrlKey: true })), null);
  assert.equal(actionForEvent(bindings, ev("Enter", { metaKey: true })), null);
  assert.equal(actionForEvent(bindings, ev("s", { ctrlKey: true })), null);
  assert.equal(actionForEvent(bindings, ev("a")), null);
  // Native newline detection: only plain Enter / Shift+Enter are handled by the browser.
  assert.equal(isNativeNewlineEvent(ev("Enter")), true);
  assert.equal(isNativeNewlineEvent(ev("Enter", { shiftKey: true })), true);
  assert.equal(isNativeNewlineEvent(ev("j", { ctrlKey: true })), false);
  assert.equal(isNativeNewlineEvent(ev("Enter", { ctrlKey: true })), false);
  assert.equal(isNativeNewlineEvent(ev("Enter", { altKey: true })), false);
});

test("user keybindings.json sample: Ctrl+Enter / Ctrl+S submit, Enter is a newline", () => {
  // The same shape as ~/.pi/agent/keybindings.json on this machine.
  const actions = {
    "tui.input.newLine": ["enter", "shift+enter", "ctrl+j"],
    "tui.input.submit": ["ctrl+enter", "ctrl+s"],
    "app.model.cycleForward": "alt+m",
  };
  const tui = readTuiBindings(actions);
  assert.deepEqual(tui.newline, ["Enter", "Shift+Enter", "Ctrl+J"]);
  assert.deepEqual(tui.submit, ["Ctrl+Enter", "Ctrl+S"]);
  assert.equal(tui.interrupt, undefined, "unrelated actions are ignored");

  const keymap = resolveKeymap(tui, null);
  assert.equal(keymap.sources.submit, "tui");
  assert.equal(keymap.sources.newline, "tui");
  assert.equal(keymap.sources.interrupt, "default");
  assert.deepEqual(keymap.interrupt, ["escape"]);

  // Enter inserts a newline (native, browser handles it); Ctrl+Enter / Ctrl+S send.
  assert.equal(actionForEvent(keymap, ev("Enter")), "newline");
  assert.equal(isNativeNewlineEvent(ev("Enter")), true);
  assert.equal(actionForEvent(keymap, ev("Enter", { ctrlKey: true })), "submit");
  assert.equal(actionForEvent(keymap, ev("s", { ctrlKey: true })), "submit");
  assert.equal(actionForEvent(keymap, ev("j", { ctrlKey: true })), "newline");
  assert.equal(actionForEvent(keymap, ev("Enter", { metaKey: true })), null, "Cmd+Enter is not bound by this config");
});

test("readTuiBindings: string form, empty list disables, invalid entries are dropped", () => {
  assert.deepEqual(readTuiBindings({ "tui.input.submit": "ctrl+enter" }).submit, ["Ctrl+Enter"]);
  assert.deepEqual(readTuiBindings({ "tui.input.submit": [] }).submit, []);
  assert.deepEqual(readTuiBindings({ "tui.input.submit": ["ctrl+enter", "bad+key", 5, ""] }).submit, ["Ctrl+Enter"]);
  assert.deepEqual(readTuiBindings({ "tui.input.submit": 42 }), {});
  assert.deepEqual(readTuiBindings(null), {});
  assert.deepEqual(readTuiBindings({"$schema": "https://pi.dev/schemas/keybindings.schema.json" } as Record<string, unknown>), {});

  // An empty list disables the action (no binding matches).
  const keymap = resolveKeymap(readTuiBindings({ "tui.input.submit": [] }), null);
  assert.deepEqual(keymap.submit, []);
  assert.equal(keymap.sources.submit, "tui");
  assert.equal(actionForEvent(keymap, ev("Enter")), null);
});

test("resolveKeymap: web override beats TUI file beats TUI default", () => {
  const tui = readTuiBindings({ "tui.input.submit": ["ctrl+enter"], "tui.input.newLine": ["enter"] });
  const overridden = resolveKeymap(tui, { submit: ["alt+enter"] });
  assert.deepEqual(overridden.submit, ["Alt+Enter"]);
  assert.equal(overridden.sources.submit, "web");
  assert.deepEqual(overridden.newline, ["Enter"]);
  assert.equal(overridden.sources.newline, "tui");
  assert.deepEqual(overridden.interrupt, ["escape"]);
  assert.equal(overridden.sources.interrupt, "default");
  // `tui` always reflects the TUI-only view (the panel shows it as the baseline).
  assert.deepEqual(overridden.tui.submit, ["Ctrl+Enter"]);
  assert.deepEqual(overridden.tui.newline, ["Enter"]);
  // null / undefined override = follow TUI.
  const cleared = resolveKeymap(tui, { submit: null, newline: undefined });
  assert.equal(cleared.sources.submit, "tui");
  assert.deepEqual(cleared.submit, ["Ctrl+Enter"]);
  // no TUI data at all -> defaults.
  const defaults = resolveKeymap(null, null);
  assert.deepEqual(defaults.submit, ["enter"]);
  assert.equal(defaults.sources.submit, "default");
});

test("conflicting bindings: newline wins over submit for the same chord", () => {
  const keymap = resolveKeymap({ submit: ["shift+enter"], newline: ["shift+enter"] }, null);
  assert.equal(actionForEvent(keymap, ev("Enter", { shiftKey: true })), "newline");
});

test("formatChord / formatChords / primaryChord", () => {
  assert.equal(formatChord("enter"), "Enter");
  assert.equal(formatChord("ctrl+enter"), "Ctrl+Enter");
  assert.equal(formatChord("shift+enter"), "Shift+Enter");
  assert.equal(formatChord("ctrl+j"), "Ctrl+J");
  assert.equal(formatChord("esc"), "Esc");
  assert.equal(formatChord("super+k"), "Super+K");
  assert.equal(formatChord("alt+ctrl+x"), "Ctrl+Alt+X");
  assert.equal(formatChord("up"), "↑");
  assert.equal(formatChord("f5"), "F5");
  assert.equal(formatChord("nonsense+++"), "nonsense+++");
  assert.equal(formatChords(["shift+enter", "ctrl+j"]), "Shift+Enter / Ctrl+J");
  assert.equal(formatChords([]), "unbound");
  assert.equal(primaryChord(["ctrl+enter", "ctrl+s"]), "Ctrl+Enter");
  assert.equal(primaryChord([]), "unbound");
});

test("insertNewline: inserts at the caret / replaces a selection", () => {
  assert.deepEqual(insertNewline("hello world", 5, 5), { text: "hello\n world", caret: 6 });
  assert.deepEqual(insertNewline("hello world", 0, 0), { text: "\nhello world", caret: 1 });
  assert.deepEqual(insertNewline("hello world", 6, 11), { text: "hello \n", caret: 7 });
  assert.deepEqual(insertNewline("abc", null, null), { text: "abc\n", caret: 4 });
  assert.deepEqual(insertNewline("abc", 99, 99), { text: "abc\n", caret: 4 });
  assert.deepEqual(insertNewline("abc", 2, 1), { text: "ab\nc", caret: 3 });
});

test("override persistence: parseOverrides / serializeOverrides round-trip", () => {
  assert.equal(KEYMAP_STORAGE_KEY, "pi-web.keymap");
  const raw = serializeOverrides({ submit: ["ctrl+enter"], newline: ["enter"] });
  assert.equal(raw, JSON.stringify({ submit: ["ctrl+enter"], newline: ["enter"] }));
  // Parsed chords are canonicalized ("ctrl+enter" -> "Ctrl+Enter").
  const parsed = parseOverrides(raw);
  assert.deepEqual(parsed, { submit: ["Ctrl+Enter"], newline: ["Enter"] });
  assert.deepEqual(parseOverrides(serializeOverrides(parsed)), parsed, "canonical form round-trips");
  assert.equal(serializeOverrides({}), "{}");
  // Garbage / partial / wrong shapes are ignored.
  assert.deepEqual(parseOverrides(null), {});
  assert.deepEqual(parseOverrides(""), {});
  assert.deepEqual(parseOverrides("{oops"), {});
  assert.deepEqual(parseOverrides("[]"), {});
  assert.deepEqual(parseOverrides("42"), {});
  assert.deepEqual(parseOverrides(JSON.stringify({ submit: "not-an-array", newline: ["enter"], bogus: ["x"] })), {
    newline: ["Enter"],
  });
  assert.deepEqual(parseOverrides(JSON.stringify({ submit: [] })), { submit: [] });
  // Round-trip keeps a disabled action disabled.
  assert.deepEqual(parseOverrides(serializeOverrides({ submit: [] })), { submit: [] });
});

test("chordsEqual ignores nothing: every modifier is significant", () => {
  const a = parseChord("ctrl+enter")!;
  assert.equal(chordsEqual(a, parseChord("ctrl+enter")!), true);
  assert.equal(chordsEqual(a, parseChord("ctrl+shift+enter")!), false);
  assert.equal(chordsEqual(a, parseChord("enter")!), false);
  assert.equal(chordsEqual(a, parseChord("super+enter")!), false);
  assert.equal(chordsEqual(a, parseChord("ctrl+return")!), true);
});

test("formatChord round-trips through parseChord for every supported key", () => {
  const specs = [
    "enter",
    "return",
    "escape",
    "esc",
    "tab",
    "space",
    "backspace",
    "delete",
    "del",
    "insert",
    "ins",
    "clear",
    "home",
    "end",
    "pageup",
    "pagedown",
    "up",
    "down",
    "left",
    "right",
    "f1",
    "f12",
    "a",
    "?",
    "/",
  ];
  for (const key of specs) {
    for (const spec of [key, `ctrl+${key}`, `shift+${key}`, `alt+${key}`, `super+${key}`]) {
      const original = parseChord(spec);
      assert.notEqual(original, null, `parse ${spec}`);
      const label = formatChord(spec);
      const reparsed = parseChord(label);
      assert.notEqual(reparsed, null, `parse(format(${spec})) -> ${label}`);
      assert.equal(chordsEqual(original!, reparsed!), true, `round-trip ${spec} -> ${label}`);
      // Double round-trip is stable (no drift after serialize -> parse -> format).
      assert.equal(formatChord(label), label, `stable label for ${spec}`);
    }
  }
  // The specific regressions: PgUp/PgDn and the arrow labels used to parse to null.
  assert.deepEqual(parseChord("PgUp"), parseChord("pageup"));
  assert.deepEqual(parseChord("PgDn"), parseChord("pagedown"));
  assert.deepEqual(parseChord("↑"), parseChord("up"));
  assert.deepEqual(parseChord("↓"), parseChord("down"));
  assert.deepEqual(parseChord("←"), parseChord("left"));
  assert.deepEqual(parseChord("→"), parseChord("right"));
  assert.deepEqual(parseChord("Shift+PgUp"), { ctrl: false, alt: false, shift: true, meta: false, key: "pageup" });
});

test("overrides containing PgUp / arrow chords survive serialize -> parse", () => {
  const overrides = { submit: ["PgUp", "Shift+PgDn"], newline: ["↑", "↓"], interrupt: ["Ctrl+→"] };
  const raw = serializeOverrides(overrides);
  const parsed = parseOverrides(raw);
  assert.deepEqual(parsed, overrides, "canonical labels keep parsing");
  const keymap = resolveKeymap(null, parsed);
  assert.deepEqual(keymap.submit, ["PgUp", "Shift+PgDn"], "no chord is dropped");
  assert.equal(actionForEvent(keymap, ev("PageUp")), "submit");
  assert.equal(actionForEvent(keymap, ev("PageDown", { shiftKey: true })), "submit");
  assert.equal(actionForEvent(keymap, ev("ArrowUp")), "newline");
  assert.equal(actionForEvent(keymap, ev("ArrowRight", { ctrlKey: true })), "interrupt");
});

test("applyOverride: picking a Send chord that Newline owns removes it from newline", () => {
  const tui = readTuiBindings({ "tui.input.newLine": ["shift+enter", "ctrl+j"], "tui.input.submit": ["enter"] });

  // Shift+Enter is a TUI newline; picking it for Send must clear that conflict,
  // otherwise the newline precedence would swallow the Send chord.
  const submitShiftEnter = applyOverride({}, tui, "submit", ["shift+enter"]);
  assert.deepEqual(submitShiftEnter, { submit: ["shift+enter"], newline: ["Ctrl+J"] });
  const keymap = resolveKeymap(tui, submitShiftEnter);
  assert.equal(actionForEvent(keymap, ev("Enter", { shiftKey: true })), "submit");
  assert.equal(actionForEvent(keymap, ev("j", { ctrlKey: true })), "newline");

  // Ctrl+J likewise; the remaining newline chord stays a real newline.
  const submitCtrlJ = applyOverride({}, tui, "submit", ["ctrl+j"]);
  assert.equal(actionForEvent(resolveKeymap(tui, submitCtrlJ), ev("j", { ctrlKey: true })), "submit");
  assert.equal(actionForEvent(resolveKeymap(tui, submitCtrlJ), ev("Enter", { shiftKey: true })), "newline");

  // A Send chord that conflicts with nothing leaves newline untouched.
  assert.deepEqual(applyOverride({}, tui, "submit", ["ctrl+enter"]), { submit: ["ctrl+enter"] });

  // A web newline override is honored as the baseline for conflict removal.
  assert.deepEqual(applyOverride({ newline: ["alt+enter"] }, tui, "submit", ["alt+enter"]), {
    submit: ["alt+enter"],
    newline: [],
  });

  // Clearing an override (null) follows the TUI again, and picking Unbound ([])
  // disables the action instead.
  assert.deepEqual(applyOverride({ submit: ["ctrl+enter"] }, tui, "submit", null), {});
  const unbound = applyOverride({}, tui, "submit", []);
  assert.deepEqual(unbound, { submit: [] });
  const keymapUnbound = resolveKeymap(tui, unbound);
  assert.deepEqual(keymapUnbound.submit, []);
  assert.equal(keymapUnbound.sources.submit, "web");
  assert.equal(actionForEvent(keymapUnbound, ev("Enter")), null, "submit no longer fires");
  assert.equal(actionForEvent(keymapUnbound, ev("Enter", { shiftKey: true })), "newline", "newline still bound");

  // Unbound for newline / interrupt never touches submit.
  assert.deepEqual(applyOverride({}, tui, "newline", []), { newline: [] });
  assert.deepEqual(applyOverride({}, tui, "interrupt", []), { interrupt: [] });
});
