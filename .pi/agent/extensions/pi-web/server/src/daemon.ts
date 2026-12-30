/**
 * pi-web daemon orchestration: config, password bootstrap, single-instance
 * lock, extension UDS server, HTTP+SSE server, plugin host and graceful
 * shutdown.
 */

import { unlinkSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { createLogger, formatError, type Logger, type LoggerLike } from "./log.ts";
import { AuthManager, type AuthManagerOptions } from "./auth.ts";
import {
	deriveAuthSecret,
	ensurePrivateDir,
	generatePassword,
	hashPassword,
	loadServerConfig,
	logFilePath,
	removePidFile,
	saveServerConfig,
	warnConfig,
	writePidFile,
	type ServerConfig,
} from "./config.ts";
import { ExtensionServer } from "./extension-server.ts";
import { startHttpServer, type HttpServerHandle } from "./http.ts";
import { acquireLock, fileExists, isSocketAccepting, removeStaleSocket, type LockHandle } from "./lock.ts";
import { PluginManager } from "./plugins.ts";
import {
	displayUrl,
	resolveAgentDir,
	resolveDataDir,
	resolveEffectiveHost,
	resolveEffectivePort,
	resolveLockPath,
	resolveSocketPath,
	resolveSessionsRoot,
	resolveWebDir,
	resolveRuntimeDir,
} from "./paths.ts";
import { HistoryIndex } from "./history.ts";
import { SessionRegistry, type CommandTimeouts } from "./sessions.ts";
import type { CliLauncher } from "./cli-launcher.ts";
import { VERSION, SERVER_NAME } from "./wire.ts";

export class AlreadyRunningError extends Error {
	readonly pid: number | null;
	readonly url: string | null;
	constructor(message: string, pid: number | null = null, url: string | null = null) {
		super(message);
		this.name = "AlreadyRunningError";
		this.pid = pid;
		this.url = url;
	}
}

export interface DaemonOptions {
	env?: NodeJS.ProcessEnv;
	port?: number | null;
	host?: string | null;
	webDir?: string | null;
	dataDir?: string | null;
	socketPath?: string | null;
	/** CLI `--password` or env `PI_WEB_PASSWORD` override for this run. */
	password?: string | null;
	/** Append logs to `<dataDir>/pi-web.log` (used when daemonized). */
	fileLog?: boolean;
	/** Suppress stdout/stderr logging (tests). */
	silent?: boolean;
	/** Test hooks. */
	heartbeatMs?: number;
	commandTimeouts?: CommandTimeouts;
	/** Max wait for a live terminal pi to disconnect after `quit` (tests). */
	liveQuitTimeoutMs?: number;
	/** Test hook: replace the tmux CLI launcher used by `/api/cli` and `/api/sessions/import`. */
	cliLauncher?: CliLauncher;
	/** Max wait for a launched pi's extension `hello` (default 15000ms). */
	launchTimeoutMs?: number;
	/** How long a fresh tmux window must survive before waiting for `hello` (default 1000ms). */
	windowAliveTimeoutMs?: number;
	/** Max wait for a `switch_session` handoff (default 15000ms). */
	switchTimeoutMs?: number;
	now?: () => number;
	/** Set false to skip scanning/loading pi-web plugins (tests). */
	startPlugins?: boolean;
	/** Explicit plugin roots (each subdirectory holds plugin.json); overrides discovery. */
	pluginRoots?: string[];
	/** Max age of the shared history index list scan (ms); 0 disables the throttle (default 1000). */
	historyListCacheMs?: number;
}

export interface RunningDaemon {
	url: string;
	host: string;
	port: number;
	pid: number;
	socketPath: string;
	dataDir: string;
	runtimeDir: string;
	webDir: string;
	sessionsRoot: string;
	logFilePath: string | null;
	config: ServerConfig;
	generatedPassword: string | null;
	passwordSource: "cli" | "env" | "stored" | "generated";
	log: Logger;
	auth: AuthManager;
	registry: SessionRegistry;
	plugins: PluginManager;
	extensionServer: ExtensionServer;
	http: HttpServerHandle;
	close(): Promise<void>;
}

export async function startDaemon(options: DaemonOptions = {}): Promise<RunningDaemon> {
	const env = options.env ?? process.env;
	const now = options.now ?? Date.now;
	const dataDir = options.dataDir ? resolvePathLike(options.dataDir) : resolveDataDir(env);
	const socketPath = options.socketPath ? resolvePathLike(options.socketPath) : resolveSocketPath(env);
	const runtimeDir = resolveRuntimeDir(env);
	const agentDir = resolveAgentDir(env);
	const sessionsRoot = resolveSessionsRoot(env);
	const webDir = resolveWebDir({ env, ...(options.webDir ? { webDir: options.webDir } : {}) });
	const logFile = options.fileLog ? logFilePath(dataDir) : null;

	ensurePrivateDir(dataDir);
	ensurePrivateDir(runtimeDir);
	const socketDir = socketPath.slice(0, socketPath.lastIndexOf("/")) || "/";
	if (socketDir !== runtimeDir) ensurePrivateDir(socketDir);

	const log = createLogger({
		...(options.silent ? { silent: true } : {}),
		...(logFile ? { filePath: logFile } : {}),
	});

	// --- config / password -------------------------------------------------
	const loaded = loadServerConfig(dataDir);
	warnConfig(loaded.warnings, log);
	let config = loaded.config;
	const cliPassword = options.password && options.password.length > 0 ? options.password : null;
	const envPassword = env.PI_WEB_PASSWORD && env.PI_WEB_PASSWORD.length > 0 ? env.PI_WEB_PASSWORD : null;
	const overridePassword = cliPassword ?? envPassword;
	let generatedPassword: string | null = null;
	let passwordSource: RunningDaemon["passwordSource"] = overridePassword ? (cliPassword ? "cli" : "env") : "stored";
	let configDirty = false;

	if (!config.passwordHash) {
		const effective = overridePassword ?? generatePassword();
		if (!overridePassword) generatedPassword = effective;
		config.passwordHash = hashPassword(effective);
		configDirty = true;
		passwordSource = overridePassword ? passwordSource : "generated";
	}
	if (typeof options.port === "number" && options.port > 0 && config.port !== options.port) {
		config.port = options.port;
		configDirty = true;
	}
	if (options.host && config.hostname !== options.host) {
		config.hostname = options.host;
		configDirty = true;
	}
	if (configDirty) {
		try {
			saveServerConfig(dataDir, config);
		} catch (error) {
			log.warn("failed to write server.json", formatError(error));
		}
	}
	if (!loaded.exists) {
		try {
			saveServerConfig(dataDir, config);
		} catch (error) {
			log.warn("failed to write server.json", formatError(error));
		}
	}

	const secret = deriveAuthSecret(overridePassword ? { password: overridePassword } : { passwordHash: config.passwordHash });
	if (!secret) throw new Error("cannot derive auth secret (no password material)");
	const auth = new AuthManager({
		passwordHash: config.passwordHash,
		password: overridePassword,
		secret,
		now,
	});

	// --- single-instance lock ---------------------------------------------
	const lockPath = resolveLockPath({ env, socketPath });
	const lockResult = acquireLock(lockPath);
	if (!lockResult.ok) {
		log.close();
		throw new AlreadyRunningError(`pi-web is already running (pid ${lockResult.pid ?? "?"})`, lockResult.pid);
	}
	const lock: LockHandle = lockResult.lock;

	const cleanupOnFailure = async () => {
		lock.release();
		log.close();
	};

	// Stale socket from a previous crash: replace it; a live socket means conflict.
	try {
		if (fileExists(socketPath)) {
			if (await isSocketAccepting(socketPath)) {
				await cleanupOnFailure();
				throw new AlreadyRunningError(`socket ${socketPath} is already in use`, null);
			}
			await removeStaleSocket(socketPath);
		}
	} catch (error) {
		if (error instanceof AlreadyRunningError) throw error;
		// ignore
	}

	// --- servers -----------------------------------------------------------
	const port = resolveEffectivePort({
		env,
		cliPort: options.port ?? null,
		configPort: config.port,
	});
	const host = resolveEffectiveHost({
		env,
		cliHost: options.host ?? null,
		configHost: config.hostname,
	});

	const history = new HistoryIndex(sessionsRoot, {
		...(options.historyListCacheMs !== undefined ? { listCacheMs: options.historyListCacheMs } : {}),
	});
	const registry = new SessionRegistry({
		history,
		log,
		now,
		env,
		socketPath,
		...(options.commandTimeouts ? { commandTimeouts: options.commandTimeouts } : {}),
		...(options.liveQuitTimeoutMs !== undefined ? { liveQuitTimeoutMs: options.liveQuitTimeoutMs } : {}),
		...(options.cliLauncher ? { cliLauncher: options.cliLauncher } : {}),
		...(options.launchTimeoutMs !== undefined ? { launchTimeoutMs: options.launchTimeoutMs } : {}),
		...(options.windowAliveTimeoutMs !== undefined ? { windowAliveTimeoutMs: options.windowAliveTimeoutMs } : {}),
		...(options.switchTimeoutMs !== undefined ? { switchTimeoutMs: options.switchTimeoutMs } : {}),
	});

	const extensionServer = new ExtensionServer({
		socketPath,
		log,
		onHello: (conn, hello) => registry.handleHello(conn, hello),
		onSnapshot: (conn, snapshot) => registry.handleSnapshot(conn, snapshot),
		onEvent: (conn, event) => registry.handleExtensionEvent(conn, event),
		onClose: (conn) => registry.handleExtensionClose(conn),
	});
	try {
		await extensionServer.listen();
	} catch (error) {
		await cleanupOnFailure();
		throw new Error(`failed to listen on extension socket ${socketPath}: ${formatError(error)}`);
	}

	const plugins = new PluginManager({
		log,
		env,
		dataDir,
		agentDir,
		...(options.pluginRoots ? { pluginRoots: options.pluginRoots } : {}),
	});
	if (options.startPlugins !== false) {
		try {
			await plugins.start();
		} catch (error) {
			log.warn("plugin host start failed", formatError(error));
		}
		const pluginEntries = plugins.list();
		const loadedPlugins = pluginEntries.filter((entry) => entry.loaded).length;
		log.info("pi-web plugins", `${loadedPlugins} loaded / ${pluginEntries.length} discovered`);
	}

	let http: HttpServerHandle;
	try {
		http = await startHttpServer({
			host,
			port,
			auth,
			registry,
			plugins,
			webDir,
			version: VERSION,
			log,
			agentDir,
			startedAt: now(),
			now,
			...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
		});
	} catch (error) {
		await plugins.stop();
		await extensionServer.close();
		await cleanupOnFailure();
		throw new Error(`failed to listen on http://${host}:${port}: ${formatError(error)}`);
	}

	try {
		writePidFile(dataDir, process.pid);
	} catch (error) {
		log.warn("failed to write pid file", formatError(error));
	}

	const url = displayUrl(host, http.port);
	log.info("pi-web daemon started", `v${VERSION} pid ${process.pid} url ${url} socket ${socketPath} data ${dataDir}`);
	log.line("");
	log.line(`${SERVER_NAME} v${VERSION} listening on ${url}`);
	log.line(`  session bridge socket: ${socketPath}`);
	log.line(`  data dir:              ${dataDir}`);
	log.line(`  sessions root:         ${sessionsRoot}`);
	if (generatedPassword) {
		log.line("");
		log.line(`  Generated password: ${generatedPassword}`);
		log.line("  Save it now — it will not be shown again. Change it with: pi-web set-password");
	} else if (passwordSource === "env" || passwordSource === "cli") {
		log.line("  Password: provided by environment/CLI override for this run");
	}

	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		log.info("pi-web daemon shutting down");
		try {
			await http.close();
		} catch (error) {
			log.debug("http close failed", formatError(error));
		}
		try {
			await registry.shutdown();
		} catch (error) {
			log.debug("registry shutdown failed", formatError(error));
		}
		try {
			await extensionServer.close();
		} catch (error) {
			log.debug("extension server close failed", formatError(error));
		}
		try {
			await plugins.stop();
		} catch (error) {
			log.debug("plugin host stop failed", formatError(error));
		}
		removePidFile(dataDir, process.pid);
		lock.release();
		try {
			if (fileExists(socketPath)) unlinkSync(socketPath);
		} catch {
			// ignore
		}
		log.info("pi-web daemon stopped");
		log.close();
	};

	return {
		url,
		host,
		port: http.port,
		pid: process.pid,
		socketPath,
		dataDir,
		runtimeDir,
		webDir,
		sessionsRoot,
		logFilePath: logFile,
		config,
		generatedPassword,
		passwordSource,
		log,
		auth,
		registry,
		plugins,
		extensionServer,
		http,
		close,
	};
}

function resolvePathLike(path: string): string {
	return resolvePath(path);
}

export type { AuthManagerOptions, LoggerLike };
