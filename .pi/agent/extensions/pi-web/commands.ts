/**
 * Slash commands registered by the pi-web extension:
 *
 *   /pi-web [status|reconnect|logs [n]]   TUI notices only (diagnostics)
 *   /pi-web-internal-new                  hidden, used by the `new_session` command
 *   /pi-web-internal-reload               hidden, used by the `reload` command
 *   /pi-web-internal-quit                 hidden, used by the `quit` command
 */

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatError, type RingLogger } from "./log.ts";
import { NEW_SESSION_INTERNAL_COMMAND, QUIT_INTERNAL_COMMAND, RELOAD_INTERNAL_COMMAND } from "./protocol.ts";

export const PI_WEB_COMMAND = "pi-web";
export { NEW_SESSION_INTERNAL_COMMAND, QUIT_INTERNAL_COMMAND, RELOAD_INTERNAL_COMMAND };

export interface PiWebStatusSnapshot {
	enabled: boolean;
	socketPath: string | null;
	/** Connection state: connected | connecting | retrying | stopped | disabled | not started. */
	state: string;
	sessionId: string | null;
	lastError: string | null;
}

export interface PiWebCommandDeps {
	logger: RingLogger;
	getStatus(): PiWebStatusSnapshot;
	/** Manual reconnect; returns the notice text to show in the TUI. */
	reconnect(): { ok: boolean; message: string };
}

export function formatStatus(status: PiWebStatusSnapshot): string {
	return [
		`pi-web: ${status.enabled ? "enabled" : "disabled"}`,
		`socket: ${status.socketPath ?? "(unresolved)"}`,
		`connection: ${status.state}`,
		`session: ${status.sessionId ?? "-"}`,
		`last error: ${status.lastError ?? "none"}`,
	].join("\n");
}

function notify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui?.notify?.(message, level);
	} catch {
		// Notifications are best-effort (no UI in print/json mode).
	}
}

const SUBCOMMANDS = ["status", "reconnect", "logs"] as const;

export function registerPiWebCommands(pi: Pick<ExtensionAPI, "registerCommand">, deps: PiWebCommandDeps): void {
	pi.registerCommand(PI_WEB_COMMAND, {
		description: "pi-web bridge: [status|reconnect|logs [n]]",
		getArgumentCompletions: (prefix: string) => {
			const trimmed = String(prefix ?? "").trimStart();
			if (trimmed.includes(" ")) return null;
			const matches = SUBCOMMANDS.filter((item) => item.startsWith(trimmed)).map((value) => ({
				value,
				label: value,
			}));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			try {
				const parts = String(args ?? "")
					.trim()
					.split(/\s+/)
					.filter(Boolean);
				const sub = (parts[0] ?? "status").toLowerCase();

				if (sub === "status") {
					notify(ctx, formatStatus(deps.getStatus()), "info");
					return;
				}
				if (sub === "reconnect") {
					const result = deps.reconnect();
					notify(ctx, result.message, result.ok ? "info" : "warning");
					return;
				}
				if (sub === "logs") {
					const requested = parts[1] !== undefined ? Number.parseInt(parts[1], 10) : 50;
					if (!Number.isFinite(requested)) {
						notify(ctx, "pi-web: logs count must be a number", "warning");
						return;
					}
					const count = Math.max(1, Math.min(deps.logger.capacity, requested));
					const lines = deps.logger.tail(count);
					notify(ctx, lines.length > 0 ? lines.join("\n") : "pi-web: no log entries", "info");
					return;
				}
				notify(ctx, "pi-web: usage: /pi-web [status|reconnect|logs [n]]", "warning");
			} catch (error) {
				deps.logger.warn("command failed", formatError(error));
				notify(ctx, `pi-web: command failed: ${formatError(error)}`, "error");
			}
		},
	});

	pi.registerCommand(NEW_SESSION_INTERNAL_COMMAND, {
		description: "Internal: start a new session (used by pi-web)",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			try {
				await ctx.newSession();
			} catch (error) {
				deps.logger.warn("new session command failed", formatError(error));
				notify(ctx, `pi-web: new session failed: ${formatError(error)}`, "error");
			}
		},
	});

	pi.registerCommand(RELOAD_INTERNAL_COMMAND, {
		description: "Internal: reload pi (used by pi-web)",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			try {
				await ctx.reload();
			} catch (error) {
				deps.logger.warn("reload command failed", formatError(error));
				notify(ctx, `pi-web: reload failed: ${formatError(error)}`, "error");
			}
		},
	});

	pi.registerCommand(QUIT_INTERNAL_COMMAND, {
		description: "Internal: quit pi (used by pi-web)",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			try {
				ctx.shutdown();
			} catch (error) {
				deps.logger.warn("quit command failed", formatError(error));
				notify(ctx, `pi-web: quit failed: ${formatError(error)}`, "error");
			}
		},
	});
}
