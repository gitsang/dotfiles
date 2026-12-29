/**
 * Argument completion for `/pi-title`.
 *
 * Pure helper (no host imports) so it can be unit-tested with `node --test`.
 * Returns full argument values (the host replaces the argument text with the
 * chosen `value`):
 *   /pi-title [auto [on|off] | gen | set "title"]
 */
export interface TitleCompletionItem {
	value: string;
	label: string;
}

const SUBCOMMANDS = ["auto", "gen", "set"] as const;
const AUTO_FLAGS = ["on", "off"] as const;

export function piTitleArgumentCompletions(prefix: string): TitleCompletionItem[] | null {
	const input = String(prefix ?? "");
	const trimmed = input.trimStart();
	if (trimmed.length === 0) {
		return SUBCOMMANDS.map((value) => ({ value, label: value }));
	}

	const spaceIndex = trimmed.search(/\s/);
	if (spaceIndex >= 0) {
		const head = trimmed.slice(0, spaceIndex).toLowerCase();
		const rest = trimmed.slice(spaceIndex + 1);
		if (head !== "auto") return null; // `gen` has no args; `set` takes free-form title text
		if (rest.includes(" ")) return null;
		const flagPrefix = rest.toLowerCase();
		const flags = AUTO_FLAGS.filter((flag) => flag.startsWith(flagPrefix));
		return flags.length > 0
			? flags.map((flag) => ({ value: `auto ${flag}`, label: `auto ${flag}` }))
			: null;
	}

	const needle = trimmed.toLowerCase();
	const matches = SUBCOMMANDS.filter((sub) => sub.startsWith(needle));
	return matches.length > 0
		? matches.map((value) => ({ value, label: value }))
		: null;
}
