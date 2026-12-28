import { test } from "node:test";
import assert from "node:assert/strict";

import { BUILTIN_COMMANDS, completeSlashCommand, isSlashPrompt, matchSlashCommands, mergeSlashCommands, normalizeCommandName, parseSlashCommand, resolveBuiltinAction } from "./commands.ts";
import type { UiCommand } from "./types.ts";

const COMMANDS: UiCommand[] = [
  { name: "model", description: "Switch model", source: "extension" },
  { name: "pi-web", description: "pi-web status", source: "extension" },
  { name: "skill:web-search", description: "Search the web", source: "skill" },
  { name: "commit", description: "Create a commit", source: "prompt" },
];

test("normalizeCommandName strips leading slashes and whitespace", () => {
  assert.equal(normalizeCommandName("model"), "model");
  assert.equal(normalizeCommandName("/model"), "model");
  assert.equal(normalizeCommandName("  /skill:web-search "), "skill:web-search");
  assert.equal(normalizeCommandName(""), "");
});

test("isSlashPrompt detects leading-slash prompts (left-trimmed)", () => {
  assert.equal(isSlashPrompt("/model"), true);
  assert.equal(isSlashPrompt("/skill:web-search foo"), true);
  assert.equal(isSlashPrompt("  /compact"), true);
  assert.equal(isSlashPrompt("/"), true);
  assert.equal(isSlashPrompt("hello"), false);
  assert.equal(isSlashPrompt("hello /model"), false);
  assert.equal(isSlashPrompt(""), false);
});

test("matchSlashCommands: only active for an incomplete first token", () => {
  assert.deepEqual(matchSlashCommands("", COMMANDS), { active: false, prefix: "", items: [] });
  assert.equal(matchSlashCommands("hello", COMMANDS).active, false);
  // Arguments after a space hide the menu.
  assert.equal(matchSlashCommands("/model gpt-5", COMMANDS).active, false);
  assert.equal(matchSlashCommands("/model ", COMMANDS).active, false);
  assert.equal(matchSlashCommands("hello /model", COMMANDS).active, false);
  // Empty prefix lists every command.
  const all = matchSlashCommands("/", COMMANDS);
  assert.equal(all.active, true);
  assert.equal(all.prefix, "");
  assert.equal(all.items.length, 4);
});

test("matchSlashCommands: prefix filtering is case-insensitive and includes skills", () => {
  const model = matchSlashCommands("/mo", COMMANDS);
  assert.equal(model.active, true);
  assert.equal(model.prefix, "mo");
  assert.deepEqual(model.items.map((item) => item.name), ["model"]);

  assert.deepEqual(matchSlashCommands("/MO", COMMANDS).items.map((item) => item.name), ["model"]);
  assert.deepEqual(matchSlashCommands("  /mod", COMMANDS).items.map((item) => item.name), ["model"]);
  assert.deepEqual(matchSlashCommands("/skill:web", COMMANDS).items.map((item) => item.name), ["skill:web-search"]);
  assert.deepEqual(matchSlashCommands("/skill", COMMANDS).items.map((item) => item.name), ["skill:web-search"]);
  assert.deepEqual(matchSlashCommands("/pi-", COMMANDS).items.map((item) => item.name), ["pi-web"]);
  assert.deepEqual(matchSlashCommands("/pi", COMMANDS).items.map((item) => item.name), ["pi-web"]);
  assert.deepEqual(matchSlashCommands("/co", COMMANDS).items.map((item) => item.name), ["commit"]);
});

test("matchSlashCommands: no matches -> inactive (prefix still reported)", () => {
  const none = matchSlashCommands("/zzz", COMMANDS);
  assert.equal(none.active, false);
  assert.equal(none.prefix, "zzz");
  assert.deepEqual(none.items, []);
  // Defensive: empty / malformed command list.
  assert.equal(matchSlashCommands("/mo", []).active, false);
  const withSlash = [{ name: "/legacy", source: "extension" } as UiCommand];
  assert.deepEqual(matchSlashCommands("/leg", withSlash).items.map((item) => item.name), ["/legacy"]);
});

test("completeSlashCommand completes to '/<name> ' and keeps arguments", () => {
  assert.equal(completeSlashCommand("/mo", "model"), "/model ");
  assert.equal(completeSlashCommand("/", "model"), "/model ");
  assert.equal(completeSlashCommand("/x", "skill:web-search"), "/skill:web-search ");
  assert.equal(completeSlashCommand("  /mo", "model"), "  /model ");
  assert.equal(completeSlashCommand("/x", "/model"), "/model ");
  assert.equal(completeSlashCommand("/model claude", "model"), "/model claude");
  assert.equal(completeSlashCommand("/mod   arg1 arg2", "model"), "/model arg1 arg2");
  // Non-slash text and empty command names are returned unchanged.
  assert.equal(completeSlashCommand("plain text", "model"), "plain text");
  assert.equal(completeSlashCommand("/mo", ""), "/mo");
});

test("mergeSlashCommands adds built-ins without shadowing session commands", () => {
  const server: UiCommand[] = [
    { name: "pi-web", description: "pi-web bridge", source: "extension" },
    { name: "reload", description: "custom reload", source: "extension" },
    { name: "skill:demo", source: "skill" },
  ];
  const merged = mergeSlashCommands(server);
  const names = merged.map((command) => command.name);
  assert.ok(names.includes("pi-web"));
  assert.ok(names.includes("reload"));
  assert.ok(names.includes("compact"));
  assert.ok(names.includes("resume"));
  // server reload wins, built-in reload not duplicated
  assert.equal(names.filter((name) => name === "reload").length, 1);
  assert.equal(merged.find((command) => command.name === "reload")?.description, "custom reload");
  assert.equal(merged.find((command) => command.name === "compact")?.source, "builtin");
  // no duplicate builtins when merging twice
  assert.equal(mergeSlashCommands(merged).filter((c) => c.name === "reload").length, 1);
  assert.ok(BUILTIN_COMMANDS.some((command) => command.name === "reload"));
});

test("parseSlashCommand splits name and args", () => {
  assert.deepEqual(parseSlashCommand("/reload"), { name: "reload", args: "" });
  assert.deepEqual(parseSlashCommand("  /model  provider/id "), { name: "model", args: "provider/id" });
  assert.deepEqual(parseSlashCommand("/compact keep auth notes"), { name: "compact", args: "keep auth notes" });
  assert.equal(parseSlashCommand("plain"), null);
  assert.equal(parseSlashCommand("/"), null);
  assert.equal(parseSlashCommand(""), null);
});

test("resolveBuiltinAction maps browser-executable built-ins and rejects TUI-only ones", () => {
  assert.deepEqual(resolveBuiltinAction("reload"), { kind: "command", command: "reload" });
  assert.deepEqual(resolveBuiltinAction("new"), { kind: "new_session" });
  assert.deepEqual(resolveBuiltinAction("compact", ""), { kind: "command", command: "compact" });
  assert.deepEqual(resolveBuiltinAction("compact", "keep auth"), { kind: "command", command: "compact", fields: { customInstructions: "keep auth" } });
  assert.deepEqual(resolveBuiltinAction("name", "My session"), { kind: "command", command: "set_session_name", fields: { name: "My session" } });
  assert.deepEqual(resolveBuiltinAction("thinking", "low"), { kind: "command", command: "set_thinking", fields: { level: "low" } });
  assert.equal(resolveBuiltinAction("thinking", "bogus")?.kind, "hint");
  assert.equal(resolveBuiltinAction("thinking", "")?.kind, "hint");
  assert.deepEqual(resolveBuiltinAction("model", "anthropic/claude"), { kind: "model", reference: "anthropic/claude" });
  assert.equal(resolveBuiltinAction("model", "")?.kind, "hint");
  assert.equal(resolveBuiltinAction("name", "")?.kind, "hint");
  assert.deepEqual(resolveBuiltinAction("resume", ""), { kind: "terminal_only", name: "resume" });
  assert.deepEqual(resolveBuiltinAction("tree", ""), { kind: "terminal_only", name: "tree" });
  assert.equal(resolveBuiltinAction("pi-web", ""), null, "extension commands are not built-ins");
  assert.equal(resolveBuiltinAction("skill:demo", ""), null);
});
