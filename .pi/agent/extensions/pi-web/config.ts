/**
 * pi-web extension configuration.
 *
 * Optional file `<agent dir>/pi-web.json` (default `~/.pi/agent/pi-web.json`,
 * honouring PI_CODING_AGENT_DIR like pi itself):
 *
 *   { "enabled": true, "socket": null, "uiPrompt": "both" }
 *
 * Missing/invalid files fall back to defaults and report warnings; they are
 * never fatal to the pi session.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatError } from "./log.ts";
import { isRecord, isUiPromptMode, type UiPromptMode } from "./protocol.ts";

export interface PiWebConfig {
	enabled: boolean;
	socket: string | null;
	uiPrompt: UiPromptMode;
}

export const DEFAULT_PI_WEB_CONFIG: Readonly<PiWebConfig> = {
	enabled: true,
	socket: null,
	uiPrompt: "both",
};

export interface DefaultConfigPathOptions {
	env?: Record<string, string | undefined>;
	homeDir?: string;
}

/**
 * `<agent dir>/pi-web.json`. Uses PI_CODING_AGENT_DIR when set (pi's
 * `--agent-dir` sets it), otherwise `~/.pi/agent/pi-web.json`.
 */
export function defaultConfigPath(options: DefaultConfigPathOptions = {}): string {
	const env = options.env ?? process.env;
	const agentDir = env.PI_CODING_AGENT_DIR?.trim();
	if (agentDir) return join(agentDir, "pi-web.json");
	return join(options.homeDir ?? homedir(), ".pi", "agent", "pi-web.json");
}

export interface LoadConfigOptions extends DefaultConfigPathOptions {
	configPath?: string;
}

export interface LoadConfigResult {
	config: PiWebConfig;
	warnings: string[];
	path: string;
	found: boolean;
}

export function loadConfig(options: LoadConfigOptions = {}): LoadConfigResult {
	const path = options.configPath ?? defaultConfigPath(options);
	const config: PiWebConfig = { ...DEFAULT_PI_WEB_CONFIG };
	const warnings: string[] = [];
	const env = options.env ?? process.env;
	// The daemon sets PI_WEB_DISABLE=1 for pi processes it owns over RPC (their
	// session traffic goes through the RPC channel, not through this bridge).
	if (env.PI_WEB_DISABLE === "1") {
		config.enabled = false;
		return { config, warnings, path, found: false };
	}

	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if (errorCode(error) !== "ENOENT") {
			warnings.push(`cannot read ${path}: ${formatError(error)}`);
		}
		return { config, warnings, path, found: false };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		warnings.push(`invalid JSON in ${path}: ${formatError(error)}`);
		return { config, warnings, path, found: true };
	}
	if (!isRecord(parsed)) {
		warnings.push(`expected a JSON object in ${path}; using defaults`);
		return { config, warnings, path, found: true };
	}

	if (parsed.enabled !== undefined) {
		if (typeof parsed.enabled === "boolean") config.enabled = parsed.enabled;
		else warnings.push(`"enabled" must be a boolean; using default true`);
	}

	if (parsed.socket !== undefined) {
		if (parsed.socket === null) config.socket = null;
		else if (typeof parsed.socket === "string") {
			const trimmed = parsed.socket.trim();
			config.socket = trimmed === "" ? null : trimmed;
		} else warnings.push(`"socket" must be a string or null; using default null`);
	}

	if (parsed.uiPrompt !== undefined) {
		if (isUiPromptMode(parsed.uiPrompt)) config.uiPrompt = parsed.uiPrompt;
		else warnings.push(`"uiPrompt" must be "off", "web" or "both"; using default "both"`);
	}

	return { config, warnings, path, found: true };
}

function errorCode(error: unknown): string | undefined {
	if (typeof error === "object" && error !== null && "code" in error) {
		const code = (error as { code?: unknown }).code;
		if (typeof code === "string") return code;
	}
	return undefined;
}
