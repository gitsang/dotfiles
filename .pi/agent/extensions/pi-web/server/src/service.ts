/**
 * Service unit / launchd plist text builders (pure functions) for
 * `pi-web service install|uninstall|status`.
 */

import { homedir } from "node:os";
import { join } from "node:path";

export const SYSTEMD_UNIT_NAME = "pi-web.service";
export const LAUNCHD_LABEL = "com.pi-web";

export interface ServiceSpec {
	nodePath: string;
	cliPath: string;
	home: string;
	port?: number | null;
	host?: string | null;
	logPath?: string | null;
	dataDir?: string | null;
}

function systemdQuote(arg: string): string {
	if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
	return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Renders the Linux systemd user unit (`~/.config/systemd/user/pi-web.service`). */
export function buildSystemdUnit(spec: ServiceSpec): string {
	const args = [spec.nodePath, spec.cliPath, "start", "--no-open"];
	if (typeof spec.port === "number" && spec.port > 0) args.push("--port", String(spec.port));
	if (spec.host) args.push("--host", spec.host);
	if (spec.dataDir) args.push("--data-dir", spec.dataDir);
	const lines = [
		"[Unit]",
		"Description=pi-web daemon (pi coding agent web UI)",
		"After=network.target",
		"",
		"[Service]",
		"Type=simple",
		`ExecStart=${args.map(systemdQuote).join(" ")}`,
		`WorkingDirectory=${systemdQuote(spec.home)}`,
		"Environment=XDG_RUNTIME_DIR=/run/user/%U",
		"Restart=on-failure",
		"RestartSec=2",
		"",
		"[Install]",
		"WantedBy=default.target",
		"",
	];
	return lines.join("\n");
}

export function systemdUnitPath(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
	const configHome = env.XDG_CONFIG_HOME?.trim();
	const base = configHome && configHome.startsWith("/") ? configHome : join(home, ".config");
	return join(base, "systemd", "user", SYSTEMD_UNIT_NAME);
}

function xmlEscape(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Renders the macOS launchd agent plist (`~/Library/LaunchAgents/com.pi-web.plist`). */
export function buildLaunchdPlist(spec: ServiceSpec): string {
	const args = [spec.nodePath, spec.cliPath, "start", "--no-open"];
	if (typeof spec.port === "number" && spec.port > 0) args.push("--port", String(spec.port));
	if (spec.host) args.push("--host", spec.host);
	if (spec.dataDir) args.push("--data-dir", spec.dataDir);
	const logPath = spec.logPath ?? join(spec.home, ".pi", "agent", "pi-web", "pi-web.log");
	const argXml = args.map((arg) => `\t\t<string>${xmlEscape(arg)}</string>`).join("\n");
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		"\t<key>Label</key>",
		`\t<string>${LAUNCHD_LABEL}</string>`,
		"\t<key>ProgramArguments</key>",
		"\t<array>",
		argXml,
		"\t</array>",
		"\t<key>WorkingDirectory</key>",
		`\t<string>${xmlEscape(spec.home)}</string>`,
		"\t<key>RunAtLoad</key>",
		"\t<true/>",
		"\t<key>KeepAlive</key>",
		"\t<dict>",
		"\t\t<key>SuccessfulExit</key>",
		"\t\t<false/>",
		"\t</dict>",
		"\t<key>StandardOutPath</key>",
		`\t<string>${xmlEscape(logPath)}</string>`,
		"\t<key>StandardErrorPath</key>",
		`\t<string>${xmlEscape(logPath)}</string>`,
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

export function launchAgentPath(home: string = homedir()): string {
	return join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}
