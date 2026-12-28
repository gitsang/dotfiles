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
