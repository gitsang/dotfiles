import { test } from "node:test";
import assert from "node:assert/strict";

import {
  basename,
  formatArgsSummary,
  formatBytes,
  formatClock,
  formatContextUsage,
  formatCost,
  formatDuration,
  formatModelRef,
  formatRelativeTime,
  formatTokens,
  hashString,
  isRecord,
  shortCwd,
  sourceLabel,
  stripAnsi,
  truncate,
} from "./format.ts";

test("formatTokens", () => {
  assert.equal(formatTokens(null), "–");
  assert.equal(formatTokens(undefined), "–");
  assert.equal(formatTokens(Number.NaN), "–");
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(1000), "1k");
  assert.equal(formatTokens(1249), "1.2k");
  assert.equal(formatTokens(1250), "1.3k");
  assert.equal(formatTokens(50000), "50k");
  assert.equal(formatTokens(250000), "250k");
  assert.equal(formatTokens(1_500_000), "1.5M");
});

test("formatBytes", () => {
  assert.equal(formatBytes(null), "–");
  assert.equal(formatBytes(undefined), "–");
  assert.equal(formatBytes(Number.NaN), "–");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(950), "950 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(32 * 1024), "32 KB");
  assert.equal(formatBytes(1_782_579), "1.7 MB");
  assert.equal(formatBytes(1024 * 1024 * 1024), "1 GB");
});

test("formatContextUsage", () => {
  assert.equal(formatContextUsage(null), "–");
  assert.equal(formatContextUsage({ tokens: 12345, window: 200000, percent: 6.17 }), "12.3k/200k (6.2%)");
  assert.equal(formatContextUsage({ tokens: 12345, window: 200000, percent: 1.25 }), "12.3k/200k (1.3%)");
  assert.equal(formatContextUsage({ tokens: null, window: 200000, percent: 12 }), "?/200k (12%)");
  assert.equal(formatContextUsage({ tokens: 50000, window: 100000, percent: null }), "50k/100k (50%)");
  assert.equal(formatContextUsage({ tokens: null, window: 200000, percent: null }), "?/200k");
});

test("formatCost", () => {
  assert.equal(formatCost(null), "–");
  assert.equal(formatCost(Number.NaN), "–");
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.0042), "$0.0042");
  assert.equal(formatCost(0.0123), "$0.012");
  assert.equal(formatCost(0.5), "$0.500");
  assert.equal(formatCost(1.234), "$1.23");
  assert.equal(formatCost(-0.25), "-$0.250");
});

test("formatDuration", () => {
  assert.equal(formatDuration(null), "–");
  assert.equal(formatDuration(-5), "–");
  assert.equal(formatDuration(120), "120ms");
  assert.equal(formatDuration(1400), "1.4s");
  assert.equal(formatDuration(2000), "2s");
  assert.equal(formatDuration(65000), "1m 5s");
  assert.equal(formatDuration(120000), "2m");
  assert.equal(formatDuration(3_780_000), "1h 3m");
  assert.equal(formatDuration(7_200_000), "2h");
});

test("formatRelativeTime", () => {
  const now = Date.parse("2024-12-03T15:00:00.000Z");
  assert.equal(formatRelativeTime(null, now), "–");
  assert.equal(formatRelativeTime("not a date", now), "–");
  assert.equal(formatRelativeTime("2024-12-03T14:59:58.000Z", now), "just now");
  assert.equal(formatRelativeTime("2024-12-03T14:59:00.000Z", now), "1m ago");
  assert.equal(formatRelativeTime("2024-12-03T14:59:30.000Z", now), "30s ago");
  assert.equal(formatRelativeTime("2024-12-03T14:55:00.000Z", now), "5m ago");
  assert.equal(formatRelativeTime("2024-12-03T13:00:00.000Z", now), "2h ago");
  assert.equal(formatRelativeTime("2024-12-01T15:00:00.000Z", now), "2d ago");
  assert.equal(formatRelativeTime("2024-11-01T15:00:00.000Z", now), "2024-11-01");
  assert.equal(formatRelativeTime(now - 30_000, now), "30s ago");
  // Future timestamps (clock skew) read as "just now".
  assert.equal(formatRelativeTime(now + 10_000, now), "just now");
});

test("formatClock returns HH:MM for local time", () => {
  assert.equal(formatClock(null), "");
  assert.match(formatClock(Date.parse("2024-12-03T14:05:00.000Z")), /^\d{2}:\d{2}$/);
});

test("truncate", () => {
  assert.equal(truncate("hello", 10), "hello");
  assert.equal(truncate("hello world", 8), "hello w…");
  assert.equal(truncate("abcdef", 6), "abcdef");
  assert.equal(truncate("abcdef", 1), "…");
  assert.equal(truncate("abcdef", 0), "");
  assert.equal(truncate("abcdef", -3), "");
});

test("formatArgsSummary", () => {
  assert.equal(formatArgsSummary(null), "");
  assert.equal(formatArgsSummary(undefined), "");
  assert.equal(formatArgsSummary({ path: "src/app.ts", limit: 50 }), "path=src/app.ts limit=50");
  assert.equal(formatArgsSummary({ command: "ls -la" }), 'command="ls -la"');
  assert.equal(formatArgsSummary({ nested: { a: 1 }, flag: true }), 'nested={"a":1} flag=true');
  assert.equal(formatArgsSummary({ skip: undefined, keep: "yes" }), "keep=yes");
  assert.equal(formatArgsSummary("raw string", 100), "raw string");
  assert.equal(formatArgsSummary(["a", "b"]), "[2]");
  const long = formatArgsSummary({ text: "x".repeat(500) }, 40);
  assert.ok(long.length <= 40);
  assert.ok(long.endsWith("…"));
});

test("shortCwd and basename", () => {
  assert.equal(shortCwd("/home/sang/projects/pi"), "~/projects/pi");
  assert.equal(shortCwd("/Users/alice/code/app/"), "~/code/app");
  assert.equal(shortCwd("/opt/work", "/opt/work"), "~");
  assert.equal(shortCwd("/opt/work/sub", "/opt/work"), "~/sub");
  assert.equal(shortCwd("/"), "/");
  assert.equal(shortCwd(""), "");
  assert.equal(shortCwd("/etc"), "/etc");
  assert.equal(basename("/home/sang/repo"), "repo");
  assert.equal(basename("repo"), "repo");
  assert.equal(basename("/home/sang/repo/"), "repo");
  assert.equal(basename(""), "");
});

test("formatModelRef and sourceLabel", () => {
  assert.equal(formatModelRef(null), "–");
  assert.equal(formatModelRef({ provider: "anthropic", id: "claude-sonnet-4-5" }), "anthropic/claude-sonnet-4-5");
  assert.equal(formatModelRef({ provider: "", id: "claude" }), "claude");
  assert.equal(formatModelRef({ provider: "openai", id: "" }), "openai");
  assert.equal(sourceLabel("live"), "live");
  assert.equal(sourceLabel("starting"), "starting");
  assert.equal(sourceLabel(null), "unknown");
  assert.equal(sourceLabel(undefined), "unknown");
});

test("isRecord and hashString", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord("x"), false);
  assert.equal(hashString(""), "811c9dc5");
  assert.equal(hashString("hello"), hashString("hello"));
  assert.notEqual(hashString("hello"), hashString("hello!"));
  assert.equal(hashString("hello").length, 8);
});

test("stripAnsi removes CSI, OSC and two-byte escapes", () => {
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m"), "red");
  assert.equal(stripAnsi("\u001b[1;32mgreen\u001b[39m text"), "green text");
  assert.equal(stripAnsi("\u001b[38;5;208m256-color\u001b[0m"), "256-color");
  // OSC 8 hyperlink + OSC 0 title (BEL and ST terminated).
  assert.equal(stripAnsi("\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007"), "link");
  assert.equal(stripAnsi("\u001b]0;title\u001b\\plain"), "plain");
  // Cursor / erase / private-mode sequences.
  assert.equal(stripAnsi("a\u001b[2Kb\r\nc"), "ab\r\nc");
  assert.equal(stripAnsi("\u001b[?25lhide cursor\u001b[?25h"), "hide cursor");
  assert.equal(stripAnsi("\u001b[2mπ 100%\u001b[0m ─\u001b[1D─"), "π 100% ──");
  // Plain text, tabs and newlines are untouched.
  assert.equal(stripAnsi("plain text\nsecond\tline"), "plain text\nsecond\tline");
  assert.equal(stripAnsi(""), "");
});
