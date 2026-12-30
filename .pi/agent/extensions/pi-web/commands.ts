/**
 * Slash commands registered by the pi-web extension:
 *
 *   /pi-web [status|reconnect|logs [n]]   TUI notices only (diagnostics)
 *   /pi-web-internal-new                  hidden, used by the `new_session` command
 *   /pi-web-internal-reload               hidden, used by the `reload` command
 *   /pi-web-internal-quit                 hidden, used by the `quit` command
 *   /pi-web-internal-switch-session <f>   hidden, used by the `switch_session` command
 */

import { statSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatError, type RingLogger } from "./log.ts";
import { NEW_SESSION_INTERNAL_COMMAND, QUIT_INTERNAL_COMMAND, RELOAD_INTERNAL_COMMAND, SWITCH_SESSION_INTERNAL_COMMAND } from "./protocol.ts";

export const PI_WEB_COMMAND = "pi-web";
export { NEW_SESSION_INTERNAL_COMMAND, QUIT_INTERNAL_COMMAND, RELOAD_INTERNAL_COMMAND, SWITCH_SESSION_INTERNAL_COMMAND };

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
	/**
	 * Outcome of a daemon-dispatched internal session switch, so the bridge can
	 * answer `switch_session` with a structured error (the command handler itself
	 * has no channel back to the daemon).
	 */
	reportSwitchOutcome?(outcome: { ok: boolean; error?: string; message?: string }): void;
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

	pi.registerCommand(SWITCH_SESSION_INTERNAL_COMMAND, {
		description: "Internal: switch to a session file (used by pi-web)",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const report = deps.reportSwitchOutcome ?? (() => {});
			const file = String(args ?? "").trim();
			if (file.length === 0) {
				deps.logger.warn("switch session command failed", "missing session file argument");
				notify(ctx, "pi-web: switch session failed: missing session file", "error");
				report({ ok: false, error: "invalid_request", message: "missing session file argument" });
				return;
			}
			let exists = false;
			try {
				exists = statSync(file).isFile();
			} catch {
				exists = false;
			}
			if (!exists) {
				deps.logger.warn("switch session command failed", `session file not found: ${file}`);
				notify(ctx, `pi-web: switch session failed: session file not found: ${file}`, "error");
				report({ ok: false, error: "not_found", message: `session file not found: ${file}` });
				return;
			}
			if (typeof ctx.switchSession !== "function") {
				deps.logger.warn("switch session command failed", "ctx.switchSession is not available in this pi host");
				notify(ctx, "pi-web: switch session failed: unsupported pi host", "error");
				report({ ok: false, error: "unsupported", message: "ctx.switchSession is not available in this pi host" });
				return;
			}
			try {
				const result = await ctx.switchSession(file);
				if (result && result.cancelled) {
					notify(ctx, "pi-web: session switch cancelled", "warning");
					report({ ok: false, error: "cancelled", message: "the session switch was cancelled" });
					return;
				}
				report({ ok: true });
			} catch (error) {
				deps.logger.warn("switch session command failed", formatError(error));
				notify(ctx, `pi-web: switch session failed: ${formatError(error)}`, "error");
				report({ ok: false, error: "switch_failed", message: formatError(error) });
			}
		},
	});
}
