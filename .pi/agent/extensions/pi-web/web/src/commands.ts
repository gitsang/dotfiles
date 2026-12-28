/**
 * Pure slash-command helpers shared by the composer's command menu and the
 * send path. No DOM / React imports so `node --test` can run this file directly.
 */

import type { UiCommand } from "./types.ts";

export interface SlashMatch {
  /** True when the composer text is an incomplete slash command with matches. */
  active: boolean;
  /** Text typed after `/` (the first token, without the slash). */
  prefix: string;
  /** Matching commands, in the order supplied by the daemon. */
  items: UiCommand[];
}

/** Command names arrive without a leading slash, but tolerate one defensively. */
export function normalizeCommandName(name: string): string {
  return name.trim().replace(/^\/+/, "");
}

/** True when a prompt text is a slash command / template invocation. */
export function isSlashPrompt(text: string): boolean {
  return /^\s*\//.test(text);
}

/**
 * Match the composer value against the session's slash commands.
 *
 * The menu is only active while the left-trimmed text starts with `/` and the
 * first token has no whitespace after the slash yet (`/model`, `/skill:foo`).
 * Once the user types a space (arguments) or no command matches, the menu is
 * hidden. An empty prefix (`/`) lists every command.
 */
export function matchSlashCommands(value: string, commands: UiCommand[]): SlashMatch {
  const text = typeof value === "string" ? value : "";
  const trimmed = text.replace(/^\s+/, "");
  if (!trimmed.startsWith("/")) return { active: false, prefix: "", items: [] };
  if (/\s/.test(trimmed)) return { active: false, prefix: "", items: [] };
  const prefix = trimmed.slice(1);
  const needle = prefix.toLowerCase();
  const items = (Array.isArray(commands) ? commands : []).filter((command) => {
    if (!command || typeof command.name !== "string") return false;
    const name = normalizeCommandName(command.name).toLowerCase();
    return name.length > 0 && name.startsWith(needle);
  });
  return { active: items.length > 0, prefix, items };
}

/**
 * Replace the first token of `text` with `/<commandName>` and keep any
 * arguments after it, leaving a trailing space for the user to type args.
 * Text that is not a slash command is returned unchanged.
 */
export function completeSlashCommand(text: string, commandName: string): string {
  const name = normalizeCommandName(commandName);
  const source = typeof text === "string" ? text : "";
  const leading = /^\s*/.exec(source)?.[0] ?? "";
  const rest = source.slice(leading.length);
  if (!rest.startsWith("/") || !name) return source;
  const afterSlash = rest.slice(1);
  const whitespace = afterSlash.search(/\s/);
  const args = whitespace === -1 ? "" : afterSlash.slice(whitespace).replace(/^\s+/, "");
  return `${leading}/${name} ${args}`;
}

// ---------------------------------------------------------------------------
// Built-in pi slash commands
// ---------------------------------------------------------------------------

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Built-in pi slash commands (docs/slash-commands.md). `pi.getCommands()` only
 * returns extension commands, prompt templates and skill commands, so the web
 * composer adds the built-ins here. Commands that need the terminal UI are
 * marked by `resolveBuiltinAction` as `terminal_only`.
 */
export const BUILTIN_COMMANDS: UiCommand[] = [
  { name: "settings", description: "Open settings", source: "builtin" },
  { name: "model", description: "Select a model (/model [provider/model])", source: "builtin" },
  { name: "thinking", description: "Set the thinking level (/thinking [level])", source: "builtin" },
  { name: "scoped-models", description: "Configure models used for interactive cycling", source: "builtin" },
  { name: "login", description: "Add provider authentication", source: "builtin" },
  { name: "logout", description: "Remove provider authentication", source: "builtin" },
  { name: "llama", description: "Manage llama.cpp router models", source: "builtin" },
  { name: "new", description: "Start a new session", source: "builtin" },
  { name: "resume", description: "Resume another session", source: "builtin" },
  { name: "name", description: "Set the session display name (/name <name>)", source: "builtin" },
  { name: "session", description: "Show current session information", source: "builtin" },
  { name: "tree", description: "Navigate the session tree", source: "builtin" },
  { name: "fork", description: "Create a new session from an earlier message", source: "builtin" },
  { name: "clone", description: "Duplicate the current session", source: "builtin" },
  { name: "compact", description: "Compact the context (/compact [instructions])", source: "builtin" },
  { name: "import", description: "Import a JSONL session", source: "builtin" },
  { name: "copy", description: "Copy the last assistant message", source: "builtin" },
  { name: "export", description: "Export the session", source: "builtin" },
  { name: "share", description: "Upload and share the session", source: "builtin" },
  { name: "bug", description: "Prepare a private bug report", source: "builtin" },
  { name: "trust", description: "Save a project trust decision", source: "builtin" },
  { name: "mcp", description: "Manage MCP servers", source: "builtin" },
  { name: "reload", description: "Reload extensions, skills, templates, themes and context", source: "builtin" },
  { name: "hotkeys", description: "Show keyboard shortcuts", source: "builtin" },
  { name: "changelog", description: "Show changelog entries", source: "builtin" },
  { name: "quit", description: "Quit Pi", source: "builtin" },
];

const BUILTIN_NAMES = new Set(BUILTIN_COMMANDS.map((command) => command.name.toLowerCase()));

export function isBuiltinCommand(name: string): boolean {
  return BUILTIN_NAMES.has(normalizeCommandName(name).toLowerCase());
}

/**
 * Merge session commands from the daemon (extension / prompt / skill) with the
 * built-in pi commands, skipping built-ins shadowed by a session command of the
 * same name.
 */
export function mergeSlashCommands(serverCommands: readonly UiCommand[] | null | undefined): UiCommand[] {
  const merged: UiCommand[] = [];
  const seen = new Set<string>();
  for (const command of Array.isArray(serverCommands) ? serverCommands : []) {
    if (!command || typeof command.name !== "string") continue;
    const name = normalizeCommandName(command.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...command, name });
  }
  for (const builtin of BUILTIN_COMMANDS) {
    if (seen.has(builtin.name.toLowerCase())) continue;
    seen.add(builtin.name.toLowerCase());
    merged.push(builtin);
  }
  return merged;
}

export interface ParsedSlashCommand {
  /** Command name without the leading slash (case preserved). */
  name: string;
  /** Trimmed arguments after the command name. */
  args: string;
}

/** Parse a slash prompt into command name + arguments; null when not a slash command. */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const source = typeof text === "string" ? text : "";
  const trimmed = source.replace(/^\s+/, "");
  if (!trimmed.startsWith("/")) return null;
  const rest = trimmed.slice(1);
  if (!rest) return null;
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest);
  if (!match) return null;
  return { name: match[1], args: (match[2] ?? "").trim() };
}

export type BuiltinAction =
  | { kind: "command"; command: string; fields?: Record<string, unknown> }
  | { kind: "new_session" }
  | { kind: "model"; reference: string }
  | { kind: "hint"; message: string }
  | { kind: "terminal_only"; name: string };

/**
 * Map a built-in pi slash command to the web action that executes it, or null
 * when the command is not a built-in (extension commands go through `prompt`).
 */
export function resolveBuiltinAction(name: string, args: string = ""): BuiltinAction | null {
  const normalized = normalizeCommandName(name).toLowerCase();
  if (!BUILTIN_NAMES.has(normalized)) return null;
  const rest = typeof args === "string" ? args.trim() : "";
  switch (normalized) {
    case "reload":
      return { kind: "command", command: "reload" };
    case "new":
      return { kind: "new_session" };
    case "compact":
      return { kind: "command", command: "compact", ...(rest ? { fields: { customInstructions: rest } } : {}) };
    case "name":
      return rest
        ? { kind: "command", command: "set_session_name", fields: { name: rest } }
        : { kind: "hint", message: "Usage: /name <name>" };
    case "model":
      return rest
        ? { kind: "model", reference: rest }
        : { kind: "hint", message: "Pick a model from the header selector, or use /model provider/id." };
    case "thinking": {
      if (!rest) {
        return { kind: "hint", message: "Pick a thinking level from the header selector, or use /thinking <level>." };
      }
      const level = rest.toLowerCase();
      if (!(THINKING_LEVELS as readonly string[]).includes(level)) {
        return { kind: "hint", message: `Invalid thinking level. Use one of: ${THINKING_LEVELS.join(", ")}.` };
      }
      return { kind: "command", command: "set_thinking", fields: { level } };
    }
    default:
      return { kind: "terminal_only", name: normalized };
  }
}
