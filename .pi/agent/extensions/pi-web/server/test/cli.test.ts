import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { verifyPasswordHash, loadServerConfig, pidFilePath } from "../src/config.ts";
import { isProcessAlive } from "../src/lock.ts";
import {
	httpJson,
	makeTempDir,
	makeTestEnv,
	removeDir,
	SERVER_ROOT,
	waitFor,
	waitForValue,
	writeFakePi,
} from "./helpers.ts";

const CLI = join(SERVER_ROOT, "bin", "pi-web.js");

interface CliResult {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of ["PI_WEB_PORT", "PI_WEB_PASSWORD", "PI_WEB_HOST", "PI_WEB_HOSTNAME", "PI_WEB_WEB_DIR", "PI_WEB_PI_BIN", "CI", "PI_WEB_LOG_LEVEL"]) {
		delete env[key];
	}
	return { ...env, ...extra };
}

function runCli(args: string[], options: { env?: Record<string, string>; cwd?: string; timeoutMs?: number } = {}): Promise<CliResult> {
	return new Promise<CliResult>((resolvePromise, reject) => {
		const child = spawn(process.execPath, [CLI, ...args], {
			cwd: options.cwd ?? "/tmp",
			env: cleanEnv(options.env),
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
			reject(new Error(`CLI timed out: ${args.join(" ")}\nstdout: ${stdout}\nstderr: ${stderr}`));
		}, options.timeoutMs ?? 12_000);
		child.on("error", reject);
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			resolvePromise({ code, signal, stdout, stderr });
		});
	});
}

interface BackgroundCli {
	child: ChildProcess;
	getOutput(): { stdout: string; stderr: string };
	url: Promise<string>;
	port: Promise<number>;
	exited: Promise<CliResult>;
	stop(): Promise<void>;
}

function startCliForeground(args: string[], env: Record<string, string>): BackgroundCli {
	const child = spawn(process.execPath, [CLI, ...args], {
		cwd: "/tmp",
		env: cleanEnv(env),
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const exited = new Promise<CliResult>((resolvePromise) => {
		child.on("exit", (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
	});
	const urlPromise = waitForValue<string>(() => {
		const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
		return match ? match[1] : undefined;
	}, 8000, "CLI startup URL");
	const portPromise = urlPromise.then((url) => Number.parseInt(url.split(":").pop() as string, 10));
	return {
		child,
		getOutput: () => ({ stdout, stderr }),
		url: urlPromise,
		port: portPromise,
		exited,
		async stop() {
			if (child.exitCode === null) {
				try {
					child.kill("SIGTERM");
				} catch {
					// ignore
				}
			}
			await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
			if (child.exitCode === null) {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
		},
	};
}

async function freePort(): Promise<number> {
	return new Promise<number>((resolvePromise, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolvePromise(port));
		});
	});
}

test("version, --version, help and argument errors from any cwd", async () => {
	const version = await runCli(["version"], { cwd: "/" });
	assert.equal(version.code, 0);
	assert.equal(version.stdout.trim(), "pi-web 0.1.0");
	const flag = await runCli(["--version"], { cwd: "/tmp" });
	assert.equal(flag.code, 0);
	assert.equal(flag.stdout.trim(), "pi-web 0.1.0");
	const help = await runCli(["help"]);
	assert.equal(help.code, 0);
	assert.match(help.stdout, /Usage: pi-web <command>/);
	assert.match(help.stdout, /start \[--port N\]/);
	assert.match(help.stdout, /service install\|uninstall\|status/);
	const helpFlag = await runCli(["--help"]);
	assert.equal(helpFlag.code, 0);
	const unknownCommand = await runCli(["frobnicate"]);
	assert.equal(unknownCommand.code, 2);
	assert.match(unknownCommand.stderr, /unknown command "frobnicate"/);
	const unknownFlag = await runCli(["start", "--nope"]);
	assert.equal(unknownFlag.code, 2);
	assert.match(unknownFlag.stderr, /unknown option: --nope/);
	const badPort = await runCli(["start", "--port", "abc"]);
	assert.equal(badPort.code, 2);
	assert.match(badPort.stderr, /invalid --port/);
	const badService = await runCli(["service", "explode"]);
	assert.equal(badService.code, 2);
	assert.match(badService.stderr, /usage: pi-web service install\|uninstall\|status/);
});

test("foreground start (random port, generated password) + auth + status + stop + logs", async () => {
	const env = makeTestEnv({ withWeb: true });
	const bg = startCliForeground(
		["start", "--port", "0", "--no-open", "--data-dir", env.dataDir, "--web-dir", env.webDir],
		{ ...env.env },
	);
	try {
		const url = await bg.url;
		const port = await bg.port;
		assert.ok(port > 0);

		// health
		const health = await httpJson(`${url}/api/health`);
		assert.equal(health.status, 200);
		assert.equal(health.json.ok, true);
		assert.equal(health.json.name, "pi-web");
		assert.equal(health.json.port, port);

		// generated password is printed once in the startup banner and only its hash is stored
		const output = await waitForValue<string>(() => {
			const match = /Generated password: (\S+)/.exec(bg.getOutput().stdout);
			return match ? match[1] : undefined;
		}, 3000, "generated password");
		assert.ok(output.length >= 16);
		assert.ok(bg.getOutput().stdout.includes(url));
		const serverJson = JSON.parse(readFileSync(join(env.dataDir, "server.json"), "utf8"));
		assert.match(serverJson.passwordHash, /^scrypt\$/);
		assert.ok(!JSON.stringify(serverJson).includes(output));
		assert.equal(serverJson.port, 7717); // --port 0 was not persisted
		// server.json is 0600
		const { statSync } = await import("node:fs");
		assert.equal(statSync(join(env.dataDir, "server.json")).mode & 0o777, 0o600);

		// login with the generated password
		const login = await httpJson(`${url}/api/auth`, { method: "POST", body: { password: output } });
		assert.equal(login.status, 200);
		// wrong password rejected
		assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: "nope" } })).status, 401);

		// status (exit 0 when running)
		const status = await runCli(["status", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(status.code, 0, status.stderr);
		assert.match(status.stdout, new RegExp(`pi-web is running \\(pid \\d+\\)`));
		assert.match(status.stdout, new RegExp(`URL:\\s+${url.replace(/[.]/g, "\\.")}`));
		assert.match(status.stdout, /version: 0\.1\.0/);

		// a second start on the same socket/data dir refuses (single instance)
		const second = await runCli(["start", "--port", "0", "--no-open", "--data-dir", env.dataDir, "--web-dir", env.webDir], { env: env.env });
		assert.equal(second.code, 1);
		assert.match(second.stderr, /already running/);

		// stop (exit 0) and process exits
		const stop = await runCli(["stop", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(stop.code, 0, stop.stderr);
		assert.match(stop.stdout, /pi-web stopped/);
		const exit = await bg.exited;
		assert.equal(exit.code, 0);
		// files cleaned up
		await waitFor(() => !existsSync(env.socketPath) && !existsSync(pidFilePath(env.dataDir)));
		assert.equal(existsSync(join(env.root, "run", "server.lock")), false);

		// status after stop → exit 1
		const statusAfter = await runCli(["status", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(statusAfter.code, 1);
		assert.match(statusAfter.stdout, /not running/);
		// stop again → exit 0 (already stopped)
		const stopAgain = await runCli(["stop", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(stopAgain.code, 0);
		assert.match(stopAgain.stdout, /not running/);
	} finally {
		await bg.stop();
		env.cleanup();
	}
});

test("daemon mode (-d): detached start, health wait, log file, duplicate start, stop", async () => {
	const env = makeTestEnv({ withWeb: true });
	const port = await freePort();
	try {
		const start = await runCli(
			["start", "-d", "--port", String(port), "--host", "127.0.0.1", "--data-dir", env.dataDir, "--web-dir", env.webDir],
			{ env: env.env },
		);
		assert.equal(start.code, 0, `${start.stdout}\n${start.stderr}`);
		assert.match(start.stdout, /pi-web started \(pid \d+\)/);
		assert.match(start.stdout, new RegExp(`URL:\\s+http://127\\.0\\.0\\.1:${port}`));
		assert.match(start.stdout, new RegExp(`log:\\s+${join(env.dataDir, "pi-web.log").replace(/[.]/g, "\\.")}`));

		const url = `http://127.0.0.1:${port}`;
		const health = await httpJson(`${url}/api/health`);
		assert.equal(health.status, 200);
		const pid = health.json.pid;
		assert.ok(isProcessAlive(pid));
		const logFile = join(env.dataDir, "pi-web.log");
		assert.ok(existsSync(logFile));
		const logContent = readFileSync(logFile, "utf8");
		assert.match(logContent, /listening on/);
		const pwMatch = /Generated password: (\S+)/.exec(logContent);
		assert.ok(pwMatch, "generated password should be in the daemon log banner");
		assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: pwMatch![1] } })).status, 200);

		// logs command tail
		const logs = await runCli(["logs", "-n", "5", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(logs.code, 0);
		const lines = logs.stdout.trim().split("\n");
		assert.ok(lines.length <= 5 && lines.length >= 1);
		const logsBad = await runCli(["logs", "-n", "abc", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(logsBad.code, 2);

		// duplicate -d start reports the already running instance (exit 0)
		const dup = await runCli(["start", "-d", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(dup.code, 0);
		assert.match(dup.stdout, /already running/);
		assert.match(dup.stdout, new RegExp(url.replace(/[.]/g, "\\.")));

		// status sees it
		const status = await runCli(["status", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		assert.equal(status.code, 0);

		// second status via server.json port (no --port): server.json was updated by --port
		const statusNoFlag = await runCli(["status", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(statusNoFlag.code, 0, statusNoFlag.stdout + statusNoFlag.stderr);

		// stop
		const stop = await runCli(["stop", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(stop.code, 0, stop.stderr);
		await waitFor(() => !isProcessAlive(pid), 4000);
		const stoppedLog = readFileSync(logFile, "utf8");
		assert.match(stoppedLog, /daemon stopped/);
	} finally {
		try {
			await runCli(["stop", "--port", String(port), "--data-dir", env.dataDir], { env: env.env });
		} catch {
			// ignore
		}
		env.cleanup();
	}
});

test("stop refuses to kill an unrelated process from a stale/forged pid file; dead pid cleaned", async () => {
	const env = makeTestEnv({ withWeb: false });
	const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
	try {
		writeFileSync(pidFilePath(env.dataDir), `${sleeper.pid}\n`);
		const refused = await runCli(["stop", "--port", "1", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(refused.code, 1);
		assert.match(refused.stderr, /refusing to kill/);
		assert.equal(isProcessAlive(sleeper.pid as number), true);

		// dead pid → treated as not running, stale pid file removed
		writeFileSync(pidFilePath(env.dataDir), "999999\n");
		const stale = await runCli(["stop", "--port", "1", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(stale.code, 0);
		assert.match(stale.stdout, /not running/);
		assert.equal(existsSync(pidFilePath(env.dataDir)), false);
	} finally {
		try {
			sleeper.kill("SIGKILL");
		} catch {
			// ignore
		}
		env.cleanup();
	}
});

test("set-password: explicit and generated passwords, running daemon restart hint", async () => {
	const env = makeTestEnv({ withWeb: false });
	try {
		// explicit password
		const set = await runCli(["set-password", "s3cret-pass", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(set.code, 0, set.stderr);
		assert.match(set.stdout, /Password saved to/);
		assert.ok(!set.stdout.includes("New password:"));
		const cfg = loadServerConfig(env.dataDir);
		assert.equal(cfg.exists, true);
		assert.ok(cfg.config.passwordHash && verifyPasswordHash("s3cret-pass", cfg.config.passwordHash));
		const { statSync } = await import("node:fs");
		assert.equal(statSync(join(env.dataDir, "server.json")).mode & 0o777, 0o600);

		// generated password (prints it once)
		const generated = await runCli(["set-password", "--data-dir", env.dataDir], { env: env.env });
		assert.equal(generated.code, 0, generated.stderr);
		const match = /New password: (\S+)/.exec(generated.stdout);
		assert.ok(match);
		const cfg2 = loadServerConfig(env.dataDir);
		assert.ok(cfg2.config.passwordHash && verifyPasswordHash(match![1], cfg2.config.passwordHash));
		assert.equal(verifyPasswordHash("s3cret-pass", cfg2.config.passwordHash as string), false);

		// start daemon (no --password) → uses stored hash
		const bg = startCliForeground(["start", "--port", "0", "--no-open", "--data-dir", env.dataDir], { ...env.env });
		try {
			const url = await bg.url;
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: match![1] } })).status, 200);
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: "s3cret-pass" } })).status, 401);
			// set-password while running notes the restart requirement
			const running = await runCli(["set-password", "new-pass-2", "--data-dir", env.dataDir], { env: env.env });
			assert.equal(running.code, 0);
			assert.match(running.stdout, /restart it for the new password/i);
			// old password still valid until restart
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: match![1] } })).status, 200);
		} finally {
			await bg.stop();
		}

		// restart → new password works
		const bg2 = startCliForeground(["start", "--port", "0", "--no-open", "--data-dir", env.dataDir], { ...env.env });
		try {
			const url = await bg2.url;
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: "new-pass-2" } })).status, 200);
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: match![1] } })).status, 401);
		} finally {
			await bg2.stop();
		}
	} finally {
		env.cleanup();
	}
});

test("PI_WEB_PASSWORD env override takes precedence over stored hash", async () => {
	const env = makeTestEnv({ withWeb: false });
	try {
		await runCli(["set-password", "stored-pass", "--data-dir", env.dataDir], { env: env.env });
		const bg = startCliForeground(["start", "--port", "0", "--no-open", "--data-dir", env.dataDir], { ...env.env, PI_WEB_PASSWORD: "env-pass" });
		try {
			const url = await bg.url;
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: "env-pass" } })).status, 200);
			assert.equal((await httpJson(`${url}/api/auth`, { method: "POST", body: { password: "stored-pass" } })).status, 401);
			// the env password is not printed in the banner
			assert.ok(!bg.getOutput().stdout.includes("env-pass"));
		} finally {
			await bg.stop();
		}
	} finally {
		env.cleanup();
	}
});

test("doctor reports PASS/WARN/FAIL lines and exit code", async () => {
	const env = makeTestEnv({ withWeb: true });
	const piBin = writeFakePi(env.root);
	const port = await freePort();
	try {
		const result = await runCli(
			["doctor", "--port", String(port), "--data-dir", env.dataDir, "--web-dir", env.webDir],
			{ env: { ...env.env, PI_WEB_PI_BIN: piBin } },
		);
		assert.match(result.stdout, /^PASS\s+node:/m);
		assert.match(result.stdout, /^PASS\s+web frontend:/m);
		assert.match(result.stdout, /^PASS\s+pi binary:/m);
		assert.match(result.stdout, new RegExp(`^PASS\\s+port: ${port} is free`, "m"));
		assert.match(result.stdout, /^WARN\s+server\.json:/m); // not created yet
		assert.equal(result.code, 0, result.stdout + result.stderr);
		assert.ok(!/^FAIL/m.test(result.stdout));

		// missing web dist → WARN, missing pi → WARN, and running daemon detected
		const emptyDir = makeTempDir("pi-web-doctor-");
		try {
			const result2 = await runCli(
				["doctor", "--port", String(port), "--data-dir", env.dataDir, "--web-dir", emptyDir],
				{ env: { ...env.env, PI_WEB_PI_BIN: "/nonexistent/pi-binary" } },
			);
			assert.match(result2.stdout, /^WARN\s+web frontend:/m);
			assert.match(result2.stdout, /^WARN\s+pi binary:/m);
			assert.equal(result2.code, 0, result2.stdout);
		} finally {
			removeDir(emptyDir);
		}

		// daemon running → doctor shows PASS daemon
		const bg = startCliForeground(["start", "--port", "0", "--no-open", "--data-dir", env.dataDir, "--web-dir", env.webDir], { ...env.env });
		try {
			const runningPort = await bg.port;
			const result3 = await runCli(
				["doctor", "--port", String(runningPort), "--data-dir", env.dataDir, "--web-dir", env.webDir],
				{ env: { ...env.env, PI_WEB_PI_BIN: piBin } },
			);
			assert.match(result3.stdout, /^PASS\s+daemon: running at http:\/\/127\.0\.0\.1:\d+/m);
			assert.match(result3.stdout, /^PASS\s+password: set in/m);
			assert.match(result3.stdout, /^PASS\s+socket:/m);
		} finally {
			await bg.stop();
		}
	} finally {
		env.cleanup();
	}
});

test("open prints the URL (no browser in CI) and honours --port/--data-dir", async () => {
	const env = makeTestEnv({ withWeb: false });
	try {
		const result = await runCli(["open", "--port", "7999", "--data-dir", env.dataDir], { env: { ...env.env, CI: "1" } });
		assert.equal(result.code, 0);
		assert.equal(result.stdout.trim(), "http://127.0.0.1:7999");
		const withHost = await runCli(["open", "--port", "8000", "--host", "0.0.0.0", "--data-dir", env.dataDir], { env: { ...env.env, CI: "1" } });
		assert.equal(withHost.stdout.trim(), "http://127.0.0.1:8000");
	} finally {
		env.cleanup();
	}
});

