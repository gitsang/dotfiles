import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_THEME_PREF,
  SYSTEM_LIGHT_QUERY,
  THEME_COLORS,
  THEME_HINTS,
  THEME_LABELS,
  THEME_PREFS,
  THEME_STORAGE_KEY,
  applyResolvedTheme,
  clearTheme,
  isThemePref,
  parseThemePref,
  readTheme,
  resolveTheme,
  writeTheme,
  type ThemeRootLike,
} from "./theme.ts";
import type { StorageLike } from "./drafts.ts";

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? (data.get(key) as string) : null),
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function throwingStorage(): StorageLike {
  const boom = (): never => {
    throw new Error("storage blocked");
  };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

test("theme constants: storage key, default, menu order and labels", () => {
  assert.equal(THEME_STORAGE_KEY, "pi-web.theme");
  assert.equal(DEFAULT_THEME_PREF, "auto");
  assert.deepEqual([...THEME_PREFS], ["auto", "dark", "light"]);
  assert.deepEqual(THEME_LABELS, { auto: "Auto", dark: "Dark", light: "Light" });
  for (const pref of THEME_PREFS) {
    assert.ok(THEME_HINTS[pref].length > 0, pref);
    assert.equal(isThemePref(pref), true, pref);
  }
  assert.equal(SYSTEM_LIGHT_QUERY, "(prefers-color-scheme: light)");
  assert.deepEqual(THEME_COLORS, { dark: "#0b0e12", light: "#f5f6f8" });
});

test("isThemePref / parseThemePref: valid values, whitespace + case, garbage falls back to auto", () => {
  for (const value of ["auto", "dark", "light"]) {
    assert.equal(parseThemePref(value), value);
  }
  assert.equal(parseThemePref("  LIGHT "), "light");
  assert.equal(parseThemePref("Dark"), "dark");
  for (const bad of [
    null,
    undefined,
    "",
    "   ",
    "blue",
    "system",
    "{}",
    "[]",
    "null",
    1,
    true,
    {},
    [],
  ]) {
    assert.equal(parseThemePref(bad), "auto", `parseThemePref(${JSON.stringify(bad)})`);
    assert.equal(isThemePref(bad), false, `isThemePref(${JSON.stringify(bad)})`);
  }
});

test("resolveTheme: explicit choice overrides the OS, auto follows it", () => {
  // [pref, systemPrefersDark, expected]
  const cases: [Parameters<typeof resolveTheme>[0], boolean, ReturnType<typeof resolveTheme>][] = [
    ["auto", true, "dark"],
    ["auto", false, "light"],
    ["dark", true, "dark"],
    ["dark", false, "dark"],
    ["light", true, "light"],
    ["light", false, "light"],
  ];
  for (const [pref, systemPrefersDark, expected] of cases) {
    assert.equal(resolveTheme(pref, systemPrefersDark), expected, `${pref} + systemDark=${systemPrefersDark}`);
  }
});

test("resolveTheme: auto flips live when the OS preference changes (pure follow logic)", () => {
  let systemPrefersDark = true;
  assert.equal(resolveTheme("auto", systemPrefersDark), "dark");
  systemPrefersDark = false;
  assert.equal(resolveTheme("auto", systemPrefersDark), "light");
  systemPrefersDark = true;
  assert.equal(resolveTheme("auto", systemPrefersDark), "dark");
  // ... while an explicit pick ignores the flip entirely.
  assert.equal(resolveTheme("light", systemPrefersDark), "light");
  assert.equal(resolveTheme("dark", !systemPrefersDark), "dark");
});

test("readTheme: missing, valid, bad values and unavailable/throwing storage", () => {
  assert.equal(readTheme(), "auto");
  assert.equal(readTheme(null), "auto");
  assert.equal(readTheme(fakeStorage()), "auto");
  assert.equal(readTheme(fakeStorage({ [THEME_STORAGE_KEY]: "light" })), "light");
  assert.equal(readTheme(fakeStorage({ [THEME_STORAGE_KEY]: "dark" })), "dark");
  assert.equal(readTheme(fakeStorage({ [THEME_STORAGE_KEY]: "auto" })), "auto");
  assert.equal(readTheme(fakeStorage({ [THEME_STORAGE_KEY]: "nonsense" })), "auto");
  assert.equal(readTheme(throwingStorage()), "auto");
});

test("writeTheme: persists the normalised value, rejects bad input to auto, survives storage errors", () => {
  const storage = fakeStorage();
  assert.equal(writeTheme("light", storage), true);
  assert.equal(storage.data.get(THEME_STORAGE_KEY), "light");
  assert.equal(writeTheme("dark", storage), true);
  assert.equal(storage.data.get(THEME_STORAGE_KEY), "dark");
  assert.equal(writeTheme("auto", storage), true);
  assert.equal(storage.data.get(THEME_STORAGE_KEY), "auto");
  // Bad input is normalised, never written verbatim.
  assert.equal(writeTheme("purple", storage), true);
  assert.equal(storage.data.get(THEME_STORAGE_KEY), "auto");
  // No storage / throwing storage: false, no throw.
  assert.equal(writeTheme("light", null), false);
  assert.equal(writeTheme("light", undefined), false);
  assert.equal(writeTheme("light", throwingStorage()), false);
});

test("clearTheme: removes the stored preference, tolerates missing storage / throws", () => {
  const storage = fakeStorage({ [THEME_STORAGE_KEY]: "dark" });
  assert.equal(clearTheme(storage), true);
  assert.equal(storage.data.has(THEME_STORAGE_KEY), false);
  assert.equal(readTheme(storage), "auto");
  assert.equal(clearTheme(null), false);
  assert.equal(clearTheme(throwingStorage()), false);
});

test("applyResolvedTheme: writes data-theme + color-scheme on the root element", () => {
  const root: ThemeRootLike = { dataset: {}, style: { colorScheme: "" } };
  applyResolvedTheme("light", root);
  assert.equal(root.dataset.theme, "light");
  assert.equal(root.style.colorScheme, "light");
  applyResolvedTheme("dark", root);
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.style.colorScheme, "dark");
});
