/**
 * pi-bot/completions.ts — argument completions for the `/pi-bot` command, as a
 * pure helper (no pi imports — like bots.ts) so bots.test.ts can load it
 * directly.
 *
 * Pi renders `label` as the menu's primary text (`label || value`) and inserts
 * `value` on accept, so `value` must be the completed argument (bot name or
 * `status` / `off`) and `label` must lead with the bot name — an earlier
 * version put only the description there and the menu showed no names.
 */

import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { BotEntry } from "./bots.ts";

/** Reserved subcommands, after the bot entries, with Chinese labels. */
const SUBCOMMAND_ITEMS: AutocompleteItem[] = [
	{ value: "status", label: "status — 查看当前 bot 的 claim 状态" },
	{ value: "launch", label: "launch <name> — 在共享 tmux 会话 pi-bot 里启动该 bot" },
	{ value: "off", label: "off — 解除当前 session 的 bot 身份" },
	{ value: "create", label: "create <name> [--project|--global] — 创建 bot（repo 内默认 .pi-bot/<name>）" },
];

/**
 * Completion items for `/pi-bot <prefix>`: the bots visible from this session's
 * cwd (value = bot name, label = `name (description)` from BOT.md, with a
 * `[project]` tag on a project bot), then `status`, `launch`, `off` and `create`.
 * Filtered by prefix against `value` (what actually gets completed);
 * `null` when nothing matches so pi falls back to its default behavior.
 */
export function botArgumentCompletions(prefix: string, entries: readonly BotEntry[]): AutocompleteItem[] | null {
	const items: AutocompleteItem[] = [
		...entries
			.filter((e) => e.bot)
			.map((e) => {
				const bot = e.bot as NonNullable<BotEntry["bot"]>;
				const label = bot.description ? `${bot.name} (${bot.description})` : bot.name;
				return { value: bot.name, label: e.scope === "project" ? `${label} [project]` : label };
			}),
		...SUBCOMMAND_ITEMS,
	];
	const filtered = items.filter((i) => i.value.startsWith(prefix));
	return filtered.length > 0 ? filtered : null;
}
