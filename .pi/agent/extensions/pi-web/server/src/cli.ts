/**
 * pi-web CLI: start / status / stop / logs / set-password / service / doctor /
 * version / open.
 *
 * Runnable as `node bin/pi-web.js ...` or `node src/cli.ts ...` from any cwd.
 */

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync, accessSync, constants as fsConstants } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect as netConnect, createServer as netCreateServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { AlreadyRunningError, startDaemon, type RunningDaemon } from "./daemon.ts";
import {
	ensurePrivateDir,
	generatePassword,
	hashPassword,
	loadServerConfig,
	logFilePath,
	readPidFile,
	removePidFile,
	saveServerConfig,
	serverConfigPath,
} from "./config.ts";
import { acquireLock, fileExists, isProcessAlive, isSocketAccepting, readLockPid } from "./lock.ts";
import {
	connectHostname,
	displayUrl,
	homeDirectory,
	parseHost,
	parsePort,
	resolveDataDir,
	resolveEffectiveHost,
	resolveEffectivePort,
	resolveInstalledPluginsDir,
	resolveLockPath,
	resolvePiBin,
	resolveSocketPath,
	resolveSessionsRoot,
	resolveWebDir,
	resolveRuntimeDir,
} from "./paths.ts";
import { buildLaunchdPlist, buildSystemdUnit, launchAgentPath, SYSTEMD_UNIT_NAME, systemdUnitPath } from "./service.ts";
import { formatError } from "./log.ts";
import { SERVER_NAME, VERSION } from "./wire.ts";

export const USAGE = `pi-web v${VERSION} — local web UI for the pi coding agent

Usage: pi-web <command> [options]

Commands:
  start [--port N] [--host H] [--web-dir PATH] [--data-dir PATH]
        [--no-open] [-d|--daemon] [--password PW]
                        Start the daemon (foreground unless -d/--daemon)
  status                Show whether the daemon is running (exit 0 if running)
  stop                  Stop a running daemon (exit 0 if stopped/already stopped)
  logs [-n N] [-f]      Show the daemon log (default 100 lines; -f to follow)
  set-password [PW]     Set (or generate) the login password
  service install|uninstall|status
                        Install/manage a systemd user unit or launchd agent
  doctor                Run environment diagnostics (PASS/WARN/FAIL lines)
  open                  Open the web UI in a browser (prints the URL)
  version               Print the pi-web version
  help                  Show this help

Environment:
  PI_WEB_PORT, PI_WEB_HOST / PI_WEB_HOSTNAME, PI_WEB_PASSWORD, PI_WEB_DATA_DIR,
  PI_WEB_SOCKET, PI_WEB_SESSION_DIR, PI_WEB_WEB_DIR, PI_WEB_PI_BIN,
  XDG_RUNTIME_DIR, PI_CODING_AGENT_DIR, PI_CODING_AGENT_SESSION_DIR
`;

interface ParsedArgs {
	command: string | null;
	positionals: string[];
	flags: Set<string>;
	values: Map<string, string>;
	errors: string[];
}

const BOOLEAN_FLAGS = new Set(["no-open", "daemon", "follow", "log-file", "help", "version"]);
const VALUE_FLAGS = new Set(["port", "host", "web-dir", "data-dir", "password", "n"]);

export function parseArgs(argv: string[]): ParsedArgs {
	const out: ParsedArgs = { command: null, positionals: [], flags: new Set(), values: new Map(), errors: [] };
	let i = 0;
	while (i < argv.length) {
		const token = argv[i];
		i += 1;
		if (token === "--") {
			for (; i < argv.length; i += 1) addPositional(out, argv[i]);
			break;
		}
		if (token.startsWith("--") && token.length > 2) {
			const eq = token.indexOf("=");
			const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
			const inlineValue = eq >= 0 ? token.slice(eq + 1) : null;
			if (BOOLEAN_FLAGS.has(name)) {
				if (inlineValue !== null) out.errors.push(`option --${name} does not take a value`);
				out.flags.add(name);
			} else if (VALUE_FLAGS.has(name)) {
				let value = inlineValue;
				if (value === null) {
					if (i >= argv.length) {
						out.errors.push(`option --${name} requires a value`);
						break;
					}
					value = argv[i];
					i += 1;
				}
				out.values.set(name, value);
			} else {
				out.errors.push(`unknown option: --${name}`);
			}
			continue;
		}
		if (token.startsWith("-") && token.length > 1 && !/^-\d+$/.test(token)) {
			const chars = token.slice(1);
			let consumed = false;
			for (let c = 0; c < chars.length; c += 1) {
				const ch = chars[c];
				if (ch === "d") out.flags.add("daemon");
				else if (ch === "f") out.flags.add("follow");
				else if (ch === "h") out.flags.add("help");
				else if (ch === "V") out.flags.add("version");
				else if (ch === "n") {
					const rest = chars.slice(c + 1);
					let value: string;
					if (rest.length > 0) value = rest;
					else if (i < argv.length) {
						value = argv[i];
						i += 1;
					} else {
						out.errors.push("option -n requires a value");
						consumed = true;
						break;
					}
					out.values.set("n", value);
					consumed = true;
					break;
				} else {
					out.errors.push(`unknown option: -${ch}`);
				}
			}
			if (consumed) continue;
			continue;
		}
		addPositional(out, token);
	}
	return out;
}

function addPositional(out: ParsedArgs, token: string): void {
	if (out.command === null) out.command = token;
	else out.positionals.push(token);
}

function writeOut(text: string): void {
	process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function writeErr(text: string): void {
	process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

function cliScriptPath(): string {
	try {
		return realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return fileURLToPath(import.meta.url);
	}
}

function cliDataDir(parsed: ParsedArgs, env: NodeJS.ProcessEnv): string {
	const explicit = parsed.values.get("data-dir");
	if (explicit && explicit.trim().length > 0) return resolve(explicit.trim());
	return resolveDataDir(env);
}

interface EffectiveConnection {
	dataDir: string;
	port: number;
	host: string;
	url: string;
}

function effectiveConnection(parsed: ParsedArgs, env: NodeJS.ProcessEnv): EffectiveConnection {
	const dataDir = cliDataDir(parsed, env);
	const loaded = loadServerConfig(dataDir);
	const cliPort = parsed.values.has("port") ? parsePort(parsed.values.get("port")) : null;
	const cliHost = parseHost(parsed.values.get("host"));
	const port = resolveEffectivePort({ env, cliPort, configPort: loaded.config.port });
	const host = resolveEffectiveHost({ env, cliHost, configHost: loaded.config.hostname });
	return { dataDir, port, host, url: displayUrl(host, port) };
}

function authorityFor(host: string, port: number): string {
	const h = connectHostname(host);
	const authority = h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
	return `${authority}:${port}`;
}

export interface HealthProbe {
	ok: boolean;
	name?: string;
	version?: string;
	pid?: number;
}

export function probeHealth(host: string, port: number, timeoutMs = 800): Promise<HealthProbe> {
	return new Promise<HealthProbe>((resolvePromise) => {
		let settled = false;
		const finish = (value: HealthProbe) => {
			if (settled) return;
			settled = true;
			resolvePromise(value);
		};
		let req: ReturnType<typeof httpRequest>;
		try {
			req = httpRequest(
				{
					host: connectHostname(host),
					port,
					path: "/api/health",
					method: "GET",
					headers: { Host: authorityFor(host, port), Accept: "application/json" },
					timeout: timeoutMs,
				},
				(res) => {
					let body = "";
					res.setEncoding("utf8");
					res.on("data", (chunk: string) => {
						body += chunk;
					});
					res.on("end", () => {
						try {
							const parsed = JSON.parse(body) as { ok?: unknown; name?: unknown; version?: unknown; pid?: unknown };
							finish({
								ok: res.statusCode === 200 && parsed.ok === true && parsed.name === SERVER_NAME,
								name: typeof parsed.name === "string" ? parsed.name : undefined,
								version: typeof parsed.version === "string" ? parsed.version : undefined,
								pid: typeof parsed.pid === "number" ? parsed.pid : undefined,
							});
						} catch {
							finish({ ok: false });
						}
					});
				},
			);
		} catch {
			finish({ ok: false });
			return;
		}
		req.on("timeout", () => {
			req.destroy();
			finish({ ok: false });
		});
		req.on("error", () => finish({ ok: false }));
		req.end();
	});
}

function openBrowser(url: string): void {
	const platform = process.platform;
	const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
	const args = platform === "win32" ? ["/c", "start", "", url] : [url];
	try {
		const child = spawn(command, args, { detached: true, stdio: "ignore" });
		child.on("error", () => {});
		child.unref();
	} catch {
		// best effort
	}
}

function shouldOpenBrowser(env: NodeJS.ProcessEnv, parsed: ParsedArgs): boolean {
	if (parsed.flags.has("no-open")) return false;
	if (env.CI && env.CI !== "0" && env.CI !== "false") return false;
	return Boolean(process.stdout.isTTY);
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

async function cmdStart(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const dataDir = cliDataDir(parsed, env);
	const webDir = parsed.values.get("web-dir") ?? null;
	let cliPort: number | null = null;
	if (parsed.values.has("port")) {
		cliPort = parsePort(parsed.values.get("port"));
		if (cliPort === null) {
			writeErr(`pi-web: invalid --port value: ${parsed.values.get("port") ?? ""}`);
			return 2;
		}
	}
	const cliHost = parsed.values.has("host") ? parseHost(parsed.values.get("host")) : null;
	const password = parsed.values.get("password") ?? null;
	const daemonize = parsed.flags.has("daemon");
	const fileLog = parsed.flags.has("log-file");

	ensurePrivateDir(dataDir);
	const loaded = loadServerConfig(dataDir);
	const effectivePort = resolveEffectivePort({ env, cliPort, configPort: loaded.config.port });
	const effectiveHost = resolveEffectiveHost({ env, cliHost, configHost: loaded.config.hostname });
	const url = displayUrl(effectiveHost, effectivePort);

	if (daemonize) {
		if (effectivePort === 0) {
			writeErr("pi-web: --port 0 cannot be used with --daemon");
			return 2;
		}
		const existing = await probeHealth(effectiveHost, effectivePort);
		if (existing.ok) {
			writeOut(`pi-web is already running (pid ${existing.pid ?? "?"}): ${url}`);
			return 0;
		}
		const logPath = logFilePath(dataDir);
		const childArgs = [
			cliScriptPath(),
			"start",
			"--no-open",
			"--port",
			String(effectivePort),
			"--host",
			effectiveHost,
			"--data-dir",
			dataDir,
			"--log-file",
		];
		if (webDir) childArgs.push("--web-dir", webDir);
		const childEnv: NodeJS.ProcessEnv = { ...env };
		if (password) childEnv.PI_WEB_PASSWORD = password;
		const fd = openSync(logPath, "a", 0o600);
		let child;
		try {
			child = spawn(process.execPath, childArgs, {
				detached: true,
				stdio: ["ignore", fd, fd],
				env: childEnv,
				cwd: homeDirectory(env),
			});
			child.unref();
		} finally {
			try {
				closeSync(fd);
			} catch {
				// ignore
			}
		}
		const deadline = Date.now() + 10_000;
		while (Date.now() < deadline) {
			const health = await probeHealth(effectiveHost, effectivePort);
			if (health.ok) {
				writeOut(`pi-web started (pid ${health.pid ?? readPidFile(dataDir) ?? "?"})`);
				writeOut(`URL:     ${url}`);
				writeOut(`log:     ${logPath}`);
				if (!loaded.config.passwordHash && !password && !env.PI_WEB_PASSWORD) {
					writeOut(`A password was generated and written to the startup banner in ${logPath} (see: pi-web logs -n 40).`);
				}
				return 0;
			}
			if (child.exitCode !== null) break;
			await delay(100);
		}
		writeErr(`pi-web: failed to start within 10s; see ${logPath}`);
		const tail = tailFile(logPath, 10);
		if (tail.length > 0) writeErr(tail);
		return 1;
	}

	let daemon: RunningDaemon;
	try {
		daemon = await startDaemon({
			env,
			dataDir,
			port: cliPort,
			host: cliHost,
			webDir,
			password,
			fileLog,
		});
	} catch (error) {
		if (error instanceof AlreadyRunningError) {
			writeErr(`pi-web is already running${error.pid ? ` (pid ${error.pid})` : ""}: ${url}`);
			return 1;
		}
		throw error;
	}
	if (shouldOpenBrowser(env, parsed)) openBrowser(daemon.url);

	await new Promise<void>((resolvePromise) => {
		let closing = false;
		const onSignal = () => {
			if (closing) {
				process.exit(1);
			}
			closing = true;
			void daemon.close().then(
				() => {
					cleanup();
					resolvePromise();
				},
				() => {
					cleanup();
					resolvePromise();
				},
			);
		};
		const cleanup = () => {
			process.removeListener("SIGINT", onSignal);
			process.removeListener("SIGTERM", onSignal);
			process.removeListener("SIGHUP", onSignal);
		};
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
		process.on("SIGHUP", onSignal);
	});
	return 0;
}

function tailFile(path: string, lines: number): string {
	try {
		const content = readFileSync(path, "utf8");
		const all = content.split("\n");
		if (all.length > 0 && all[all.length - 1] === "") all.pop();
		return `${all.slice(Math.max(0, all.length - lines)).join("\n")}${all.length > 0 ? "\n" : ""}`;
	} catch {
		return "";
	}
}

// ---------------------------------------------------------------------------
// status / stop
// ---------------------------------------------------------------------------

async function cmdStatus(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const conn = effectiveConnection(parsed, env);
	const pidFromFile = readPidFile(conn.dataDir);
	const health = await probeHealth(conn.host, conn.port);
	if (health.ok) {
		const pid = health.pid ?? pidFromFile;
		writeOut(`pi-web is running (pid ${pid ?? "?"})`);
		writeOut(`URL:     ${conn.url}`);
		writeOut(`version: ${health.version ?? VERSION}`);
		writeOut(`port:    ${conn.port}`);
		return 0;
	}
	if (pidFromFile !== null && isProcessAlive(pidFromFile)) {
		writeErr(`pi-web: process ${pidFromFile} is alive but ${conn.url}/api/health did not respond`);
		return 1;
	}
	writeOut("pi-web is not running");
	return 1;
}

function commandLineOf(pid: number): string | null {
	try {
		if (process.platform === "linux") {
			const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
			return raw.split("\0").filter((part) => part.length > 0).join(" ");
		}
	} catch {
		// fall through
	}
	try {
		const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 1500 });
		if (result.status === 0 && typeof result.stdout === "string") return result.stdout.trim();
	} catch {
		// ignore
	}
	return null;
}

function looksLikePiWebProcess(pid: number): boolean {
	const cmdline = commandLineOf(pid);
	if (cmdline === null) return true; // cannot inspect → trust the pid file
	const lower = cmdline.toLowerCase();
	return lower.includes("pi-web");
}

async function cleanupStaleRuntimeFiles(env: NodeJS.ProcessEnv, dataDir: string): Promise<void> {
	const socketPath = resolveSocketPath(env);
	if (fileExists(socketPath) && !(await isSocketAccepting(socketPath))) {
		try {
			rmSync(socketPath, { force: true });
		} catch {
			// ignore
		}
	}
	const lockPath = resolveLockPath({ env, socketPath });
	if (readLockPid(lockPath) === null) {
		try {
			rmSync(lockPath, { force: true });
		} catch {
			// ignore
		}
	}
	void dataDir;
}

async function cmdStop(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const conn = effectiveConnection(parsed, env);
	const pidFromFile = readPidFile(conn.dataDir);
	if (pidFromFile === null || !isProcessAlive(pidFromFile)) {
		if (pidFromFile !== null) removePidFile(conn.dataDir, pidFromFile);
		await cleanupStaleRuntimeFiles(env, conn.dataDir);
		writeOut("pi-web is not running");
		return 0;
	}
	const health = await probeHealth(conn.host, conn.port);
	let targetPid = pidFromFile;
	if (health.ok) {
		if (typeof health.pid === "number" && health.pid !== pidFromFile) targetPid = health.pid;
	} else if (!looksLikePiWebProcess(pidFromFile)) {
		writeErr(`pi-web: refusing to kill pid ${pidFromFile}: it does not look like a pi-web process and /api/health is unreachable`);
		return 1;
	}
	try {
		process.kill(targetPid, "SIGTERM");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
			writeErr(`pi-web: failed to signal pid ${targetPid}: ${formatError(error)}`);
			return 1;
		}
	}
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline && isProcessAlive(targetPid)) {
		await delay(100);
	}
	if (isProcessAlive(targetPid)) {
		try {
			process.kill(targetPid, "SIGKILL");
		} catch {
			// ignore
		}
		await delay(200);
	}
	removePidFile(conn.dataDir, pidFromFile);
	if (targetPid !== pidFromFile) removePidFile(conn.dataDir, targetPid);
	await cleanupStaleRuntimeFiles(env, conn.dataDir);
	writeOut(`pi-web stopped (pid ${targetPid})`);
	return 0;
}

// ---------------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------------

function parseLinesOption(parsed: ParsedArgs): number | null {
	const raw = parsed.values.get("n");
	if (raw === undefined) return 100;
	if (!/^\d+$/.test(raw.trim())) return null;
	const n = Number.parseInt(raw.trim(), 10);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function cmdLogs(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const dataDir = cliDataDir(parsed, env);
	const lines = parseLinesOption(parsed);
	if (lines === null) {
		writeErr("pi-web: invalid -n value");
		return 2;
	}
	const path = logFilePath(dataDir);
	if (!existsSync(path)) {
		writeOut(`pi-web: no log file at ${path}`);
		return 0;
	}
	const tail = tailFile(path, lines);
	if (tail.length > 0) process.stdout.write(tail);
	if (!parsed.flags.has("follow")) return 0;

	let offset = statSync(path).size;
	let following = true;
	const onSigint = () => {
		following = false;
	};
	process.on("SIGINT", onSigint);
	process.on("SIGTERM", onSigint);
	try {
		while (following) {
			await delay(300);
			let size = 0;
			try {
				size = statSync(path).size;
			} catch {
				continue;
			}
			if (size < offset) offset = 0;
			if (size > offset) {
				try {
					const buf = readFileSync(path);
					const slice = buf.subarray(offset, size).toString("utf8");
					if (slice.length > 0) process.stdout.write(slice);
				} catch {
					// ignore
				}
				offset = size;
			}
		}
	} finally {
		process.removeListener("SIGINT", onSigint);
		process.removeListener("SIGTERM", onSigint);
	}
	return 0;
}

// ---------------------------------------------------------------------------
// set-password
// ---------------------------------------------------------------------------

async function cmdSetPassword(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const dataDir = cliDataDir(parsed, env);
	ensurePrivateDir(dataDir);
	const loaded = loadServerConfig(dataDir);
	const provided = parsed.positionals[0];
	const generated = provided === undefined || provided.length === 0;
	const password = generated ? generatePassword() : provided;
	const config = {
		...loaded.config,
		createdAt: loaded.config.createdAt || new Date().toISOString(),
		passwordHash: hashPassword(password),
	};
	saveServerConfig(dataDir, config);
	if (generated) writeOut(`New password: ${password}`);
	writeOut(`Password saved to ${serverConfigPath(dataDir)}`);
	if (env.PI_WEB_PASSWORD) writeOut("Note: PI_WEB_PASSWORD is set and overrides the stored password at runtime.");
	const conn = effectiveConnection(parsed, env);
	const health = await probeHealth(conn.host, conn.port);
	const pid = readPidFile(dataDir);
	if (health.ok || (pid !== null && isProcessAlive(pid))) {
		writeOut("pi-web is running — restart it for the new password to take effect (pi-web stop && pi-web start).");
	}
	return 0;
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

function findExecutableInPath(bin: string, env: NodeJS.ProcessEnv): string | null {
	if (bin.includes("/")) {
		try {
			accessSync(bin, fsConstants.X_OK);
			return bin;
		} catch {
			return null;
		}
	}
	const pathValue = env.PATH ?? "";
	for (const dir of pathValue.split(":")) {
		if (!dir) continue;
		const candidate = join(dir, bin);
		try {
			const st = statSync(candidate);
			if (!st.isFile()) continue;
			accessSync(candidate, fsConstants.X_OK);
			return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

function portIsFree(host: string, port: number): Promise<"free" | "in_use" | "unavailable"> {
	return new Promise((resolvePromise) => {
		const probe = netCreateServer();
		probe.once("error", (error) => {
			const code = (error as NodeJS.ErrnoException).code;
			resolvePromise(code === "EADDRINUSE" ? "in_use" : "unavailable");
		});
		probe.once("listening", () => {
			probe.close(() => resolvePromise("free"));
		});
		try {
			probe.listen(port, host);
		} catch {
			resolvePromise("unavailable");
		}
	});
}

async function cmdDoctor(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const lines: string[] = [];
	let failures = 0;
	const pass = (label: string, detail: string) => lines.push(`PASS  ${label}: ${detail}`);
	const warn = (label: string, detail: string) => lines.push(`WARN  ${label}: ${detail}`);
	const fail = (label: string, detail: string) => {
		failures += 1;
		lines.push(`FAIL  ${label}: ${detail}`);
	};

	// node
	const major = Number(process.versions.node.split(".")[0]);
	if (Number.isFinite(major) && major >= 22) pass("node", `v${process.versions.node}`);
	else fail("node", `v${process.versions.node} (need Node 22+; 26 recommended for native TypeScript)`);
	const tsFeature = (process.features as { typescript?: string | false } | undefined)?.typescript;
	if (tsFeature) pass("typescript", `native type stripping available (${tsFeature})`);
	else warn("typescript", "native type stripping not detected; Node 22.18+/26 is recommended");

	const dataDir = cliDataDir(parsed, env);
	const runtimeDir = resolveRuntimeDir(env);
	const socketPath = resolveSocketPath(env);
	const lockPath = resolveLockPath({ env, socketPath });
	const pluginsDir = resolveInstalledPluginsDir(env);
	const webDir = resolveWebDir({ env, webDir: parsed.values.get("web-dir") ?? null });
	const sessionsRoot = resolveSessionsRoot(env);

	// data dir
	if (existsSync(dataDir)) {
		try {
			const st = statSync(dataDir);
			const mode = st.mode & 0o777;
			if ((mode & 0o077) === 0) pass("data dir", `${dataDir} (0${mode.toString(8)})`);
			else warn("data dir", `${dataDir} permissions 0${mode.toString(8)} (expected 0700)`);
			accessSync(dataDir, fsConstants.W_OK);
			pass("data dir writable", dataDir);
		} catch (error) {
			fail("data dir", `${dataDir}: ${formatError(error)}`);
		}
	} else {
		pass("data dir", `${dataDir} (does not exist yet; created on start)`);
	}

	// server.json / password
	const loaded = loadServerConfig(dataDir);
	if (loaded.exists) {
		for (const warning of loaded.warnings) warn("server.json", warning);
		if (loaded.config.passwordHash) pass("password", `set in ${loaded.path}`);
		else warn("password", `no password hash in ${loaded.path}; one will be generated on next start`);
	} else {
		warn("server.json", `${loaded.path} not found (created on first start)`);
	}

	// runtime dir / socket / lock
	if (existsSync(runtimeDir)) {
		try {
			const mode = statSync(runtimeDir).mode & 0o777;
			if ((mode & 0o077) === 0) pass("runtime dir", `${runtimeDir} (0${mode.toString(8)})`);
			else warn("runtime dir", `${runtimeDir} permissions 0${mode.toString(8)} (expected 0700)`);
		} catch {
			// ignore
		}
	} else {
		pass("runtime dir", `${runtimeDir} (does not exist yet; created on start)`);
	}
	if (existsSync(socketPath)) {
		if (await isSocketAccepting(socketPath)) {
			if (readLockPid(lockPath) !== null) pass("socket", `${socketPath} (daemon listening)`);
			else warn("socket", `${socketPath} is accepting connections but no pi-web lock is held`);
		} else {
			warn("socket", `${socketPath} is a stale socket file (removed on next start)`);
		}
	} else {
		pass("socket", `${socketPath} (free)`);
	}
	if (existsSync(pluginsDir)) pass("plugins dir", pluginsDir);
	else pass("plugins dir", `${pluginsDir} (does not exist yet; optional, plugins are discovered from it on start)`);

	// web dist
	const indexFile = join(webDir, "index.html");
	if (existsSync(indexFile)) pass("web frontend", indexFile);
	else warn("web frontend", `missing ${indexFile} — build it with: cd web && npm install && npm run build (or pass --web-dir)`);

	// sessions root
	if (existsSync(sessionsRoot)) pass("sessions root", sessionsRoot);
	else warn("sessions root", `${sessionsRoot} does not exist yet (no history to show)`);

	// pi binary
	const piBin = resolvePiBin(env);
	const piResolved = findExecutableInPath(piBin, env);
	if (piResolved) pass("pi binary", piResolved);
	else warn("pi binary", `not found (${piBin}); daemon-owned rpc sessions (new/resume) need it — set PI_WEB_PI_BIN or add pi to PATH`);

	// port / running daemon
	const conn = effectiveConnection(parsed, env);
	const health = await probeHealth(conn.host, conn.port);
	if (health.ok) {
		pass("daemon", `running at ${conn.url} (pid ${health.pid ?? "?"}, v${health.version ?? "?"})`);
	} else if (conn.port === 0) {
		pass("port", "ephemeral (0)");
	} else {
		const free = await portIsFree(connectHostname(conn.host), conn.port);
		if (free === "free") pass("port", `${conn.port} is free (daemon not running)`);
		else if (free === "in_use") fail("port", `${conn.port} is in use by another process`);
		else warn("port", `could not test ${conn.host}:${conn.port}`);
	}

	writeOut(lines.join("\n"));
	writeOut("");
	writeOut(failures === 0 ? "doctor: no failures" : `doctor: ${failures} failure(s)`);
	return failures === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// service
// ---------------------------------------------------------------------------

function runCommand(command: string, args: string[]): { ok: boolean; status: number | null; output: string; missing: boolean } {
	const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000 });
	const missing = (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
	return { ok: result.status === 0, status: result.status, output, missing };
}

async function cmdService(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const action = parsed.positionals[0];
	if (!action || !["install", "uninstall", "status"].includes(action)) {
		writeErr("usage: pi-web service install|uninstall|status");
		return 2;
	}
	const home = homeDirectory(env);
	const spec = {
		nodePath: process.execPath,
		cliPath: cliScriptPath(),
		home,
		port: parsed.values.has("port") ? parsePort(parsed.values.get("port")) : null,
		host: parsed.values.has("host") ? parseHost(parsed.values.get("host")) : null,
		dataDir: parsed.values.has("data-dir") ? resolve(parsed.values.get("data-dir") as string) : null,
		logPath: logFilePath(cliDataDir(parsed, env)),
	};

	if (process.platform === "linux") {
		const unitPath = systemdUnitPath(home, env);
		if (action === "install") {
			mkdirSync(dirname(unitPath), { recursive: true });
			writeFileSync(unitPath, buildSystemdUnit(spec), { mode: 0o644 });
			writeOut(`Wrote ${unitPath}`);
			const reload = runCommand("systemctl", ["--user", "daemon-reload"]);
			if (reload.missing) {
				writeOut("systemctl not found — run manually: systemctl --user daemon-reload && systemctl --user enable --now " + SYSTEMD_UNIT_NAME);
				return 0;
			}
			if (!reload.ok) writeErr(`systemctl --user daemon-reload failed: ${reload.output}`);
			const enable = runCommand("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT_NAME]);
			if (enable.ok) writeOut(`Enabled and started ${SYSTEMD_UNIT_NAME} (systemctl --user enable --now ${SYSTEMD_UNIT_NAME})`);
			else writeErr(`systemctl --user enable --now ${SYSTEMD_UNIT_NAME} failed: ${enable.output}\nRun it manually once the issue is fixed.`);
			writeOut("Check status with: pi-web status");
			return 0;
		}
		if (action === "uninstall") {
			const disable = runCommand("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT_NAME]);
			if (disable.missing) writeOut("systemctl not found — removing unit file only");
			else if (!disable.ok) writeErr(`systemctl --user disable --now ${SYSTEMD_UNIT_NAME}: ${disable.output}`);
			try {
				rmSync(unitPath, { force: true });
				writeOut(`Removed ${unitPath}`);
			} catch (error) {
				writeErr(`failed to remove ${unitPath}: ${formatError(error)}`);
				return 1;
			}
			if (!disable.missing) runCommand("systemctl", ["--user", "daemon-reload"]);
			return 0;
		}
		// status
		if (!existsSync(unitPath)) writeOut(`Unit file not installed: ${unitPath}`);
		else writeOut(`Unit file: ${unitPath}`);
		const active = runCommand("systemctl", ["--user", "is-active", SYSTEMD_UNIT_NAME]);
		if (active.missing) {
			writeOut("systemctl not available");
			return existsSync(unitPath) ? 0 : 1;
		}
		writeOut(`systemctl --user is-active: ${active.output || "(no output)"}`);
		const status = runCommand("systemctl", ["--user", "status", SYSTEMD_UNIT_NAME, "--no-pager", "-n", "10"]);
		if (status.output) writeOut(status.output);
		return active.ok ? 0 : 1;
	}

	if (process.platform === "darwin") {
		const plistPath = launchAgentPath(home);
		if (action === "install") {
			mkdirSync(dirname(plistPath), { recursive: true });
			writeFileSync(plistPath, buildLaunchdPlist(spec), { mode: 0o644 });
			writeOut(`Wrote ${plistPath}`);
			const load = runCommand("launchctl", ["load", "-w", plistPath]);
			if (load.missing) writeOut("launchctl not found — load the plist manually");
			else if (load.ok) writeOut("Loaded launch agent com.pi-web");
			else writeErr(`launchctl load failed: ${load.output}`);
			return 0;
		}
		if (action === "uninstall") {
			const unload = runCommand("launchctl", ["unload", "-w", plistPath]);
			if (unload.missing) writeOut("launchctl not found — removing plist only");
			else if (!unload.ok) writeErr(`launchctl unload: ${unload.output}`);
			try {
				rmSync(plistPath, { force: true });
				writeOut(`Removed ${plistPath}`);
			} catch (error) {
				writeErr(`failed to remove ${plistPath}: ${formatError(error)}`);
				return 1;
			}
			return 0;
		}
		if (!existsSync(plistPath)) writeOut(`Launch agent not installed: ${plistPath}`);
		else writeOut(`Launch agent: ${plistPath}`);
		const list = runCommand("launchctl", ["list", "com.pi-web"]);
		if (list.missing) {
			writeOut("launchctl not available");
			return 0;
		}
		writeOut(list.output || "(not loaded)");
		return list.ok ? 0 : 1;
	}

	writeErr(`pi-web service: unsupported platform "${process.platform}". Use "pi-web start --no-open -d" with your own supervisor instead.`);
	return 1;
}

// ---------------------------------------------------------------------------
// version / open / help
// ---------------------------------------------------------------------------

async function cmdOpen(parsed: ParsedArgs, env: NodeJS.ProcessEnv): Promise<number> {
	const conn = effectiveConnection(parsed, env);
	writeOut(conn.url);
	if (!(env.CI && env.CI !== "0" && env.CI !== "false")) openBrowser(conn.url);
	return 0;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
	const parsed = parseArgs(argv);
	let code = 1;
	try {
		if (parsed.errors.length > 0) {
			for (const error of parsed.errors) writeErr(`pi-web: ${error}`);
			writeErr(USAGE);
			process.exitCode = 2;
			return 2;
		}
		if (parsed.flags.has("version") && parsed.command === null) {
			writeOut(`pi-web ${VERSION}`);
			process.exitCode = 0;
			return 0;
		}
		if (parsed.flags.has("help") || parsed.command === "help") {
			process.stdout.write(USAGE);
			process.exitCode = 0;
			return 0;
		}
		const command = parsed.command ?? "help";
		switch (command) {
			case "start":
				code = await cmdStart(parsed, env);
				break;
			case "status":
				code = await cmdStatus(parsed, env);
				break;
			case "stop":
				code = await cmdStop(parsed, env);
				break;
			case "logs":
				code = await cmdLogs(parsed, env);
				break;
			case "set-password":
				code = await cmdSetPassword(parsed, env);
				break;
			case "service":
				code = await cmdService(parsed, env);
				break;
			case "doctor":
				code = await cmdDoctor(parsed, env);
				break;
			case "open":
				code = await cmdOpen(parsed, env);
				break;
			case "version":
				writeOut(`pi-web ${VERSION}`);
				code = 0;
				break;
			default:
				writeErr(`pi-web: unknown command "${command}"`);
				writeErr(USAGE);
				code = 2;
		}
	} catch (error) {
		writeErr(`pi-web: ${formatError(error)}`);
		code = 1;
	}
	process.exitCode = code;
	return code;
}

function isDirectRun(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (isDirectRun()) {
	void runCli(process.argv.slice(2));
}

export { acquireLock };
