import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkCliCwd,
	connectHostname,
	isPathInside,
	realPathOrResolved,
	resolveCliCwdRoots,
	displayUrl,
	defaultWebDir,
	isAllowedHostHeader,
	isAllowedOrigin,
	parsePort,
	resolveDataDir,
	resolveEffectiveHost,
	resolveEffectivePort,
	resolveInstalledPluginsDir,
	resolveLockPath,
	resolvePiBin,
	resolveRuntimeDir,
	resolveSessionsRoot,
	resolveSocketPath,
	resolveStatusStoreDir,
	resolveTelecomPresenceDir,
	resolveWebDir,
} from "../src/paths.ts";
import { resolveSocketPath as extensionResolveSocketPath } from "../../protocol.ts";
import {
	deriveAuthSecret,
	generatePassword,
	hashPassword,
	isPasswordHash,
	loadServerConfig,
	serverConfigPath,
	saveServerConfig,
	verifyPasswordHash,
	defaultServerConfig,
} from "../src/config.ts";
import { acquireLock, isProcessAlive, readLockPid } from "../src/lock.ts";
import { buildLaunchdPlist, buildSystemdUnit, launchAgentPath, systemdUnitPath } from "../src/service.ts";
import { fileMode, makeTempDir, removeDir, waitFor } from "./helpers.ts";

test("socket path parity with extension protocol.ts", () => {
	const cases: Array<Record<string, string | undefined>> = [
		{},
		{ PI_WEB_SOCKET: "/custom/agent.sock" },
		{ PI_WEB_SOCKET: "" },
		{ XDG_RUNTIME_DIR: "/run/user/1000" },
		{ XDG_RUNTIME_DIR: "relative/path" },
		{ XDG_RUNTIME_DIR: "/run/user/1000", PI_WEB_SOCKET: "/tmp/override.sock" },
	];
	for (const env of cases) {
		assert.equal(resolveSocketPath(env, 1000), extensionResolveSocketPath({ env, uid: 1000 }), `env=${JSON.stringify(env)}`);
	}
});

test("runtime/explicit socket directories", () => {
	assert.equal(resolveRuntimeDir({ XDG_RUNTIME_DIR: "/run/user/1000" }, 1000), "/run/user/1000/pi-web");
	assert.equal(resolveRuntimeDir({ XDG_RUNTIME_DIR: "not-absolute" }, 1000), "/tmp/pi-web-1000");
	assert.equal(resolveRuntimeDir({}, 42), "/tmp/pi-web-42");
	assert.equal(resolveSocketPath({}, 42), "/tmp/pi-web-42/agent.sock");
});

test("foreign-liveness record dirs follow XDG_RUNTIME_DIR like the writers do", () => {
	// pi-status: $XDG_RUNTIME_DIR/pi-status, else <tmpdir>/pi-status-<uid>
	assert.equal(resolveStatusStoreDir({ XDG_RUNTIME_DIR: "/run/user/1000" }, 1000), "/run/user/1000/pi-status");
	assert.equal(resolveStatusStoreDir({ XDG_RUNTIME_DIR: "relative" }, 1000), join(tmpdir(), "pi-status-1000"));
	assert.equal(resolveStatusStoreDir({}, 42), join(tmpdir(), "pi-status-42"));
	// pi-telecom: PI_TELECOM_DIR > $XDG_RUNTIME_DIR/pi-telecom (only when that runtime dir is
	// a directory owned by this uid, like pi-telecom's own transport root) > <tmpdir>/pi-telecom-<uid>, + /presence
	assert.equal(resolveTelecomPresenceDir({ PI_TELECOM_DIR: "/custom/t" }, 1000), "/custom/t/presence");
	const uid = typeof process.getuid === "function" ? process.getuid() : 0;
	const runtimeDir = makeTempDir("pi-web-xdg-");
	try {
		assert.equal(resolveTelecomPresenceDir({ XDG_RUNTIME_DIR: runtimeDir }, uid), join(runtimeDir, "pi-telecom", "presence"));
		// another uid's runtime dir (or a missing one) is not where pi-telecom writes
		assert.equal(resolveTelecomPresenceDir({ XDG_RUNTIME_DIR: runtimeDir }, uid + 1), join(tmpdir(), `pi-telecom-${uid + 1}`, "presence"));
		assert.equal(
			resolveTelecomPresenceDir({ XDG_RUNTIME_DIR: "/run/user/1000" }, 1000),
			join(tmpdir(), "pi-telecom-1000", "presence"),
		);
	} finally {
		removeDir(runtimeDir);
	}
	assert.equal(resolveTelecomPresenceDir({ XDG_RUNTIME_DIR: "relative" }, 1000), join(tmpdir(), "pi-telecom-1000", "presence"));
});

test("installed plugins dir follows data dir", () => {
	assert.equal(resolveInstalledPluginsDir({ HOME: "/h", PI_WEB_DATA_DIR: "/tmp/d" }), "/tmp/d/plugins");
	assert.equal(resolveInstalledPluginsDir({ HOME: "/h" }), "/h/.pi/agent/pi-web/plugins");
});

test("lock path follows PI_WEB_SOCKET override", () => {
	const uid = typeof process.getuid === "function" ? process.getuid() : 0;
	assert.equal(resolveLockPath({ env: {}, socketPath: `/tmp/pi-web-${uid}/agent.sock` }), `/tmp/pi-web-${uid}/server.lock`);
	const custom = { env: { PI_WEB_SOCKET: "/tmp/my-dir/custom.sock" }, socketPath: "/tmp/my-dir/custom.sock" };
	assert.equal(resolveLockPath(custom), "/tmp/my-dir/server.lock");
	assert.equal(resolveLockPath({ env: { XDG_RUNTIME_DIR: "/run/user/7" }, socketPath: "/run/user/7/pi-web/agent.sock" }), "/run/user/7/pi-web/server.lock");
});

test("data dir and sessions root precedence", () => {
	const env = { HOME: "/home/tester", PI_WEB_DATA_DIR: "/tmp/custom-data" };
	assert.equal(resolveDataDir(env), "/tmp/custom-data");
	assert.equal(resolveDataDir({ HOME: "/home/tester" }), "/home/tester/.pi/agent/pi-web");

	assert.equal(resolveSessionsRoot({ HOME: "/h", PI_WEB_SESSION_DIR: "/s1", PI_CODING_AGENT_SESSION_DIR: "/s2", PI_CODING_AGENT_DIR: "/a" }), "/s1");
	assert.equal(resolveSessionsRoot({ HOME: "/h", PI_CODING_AGENT_SESSION_DIR: "/s2", PI_CODING_AGENT_DIR: "/a" }), "/s2");
	assert.equal(resolveSessionsRoot({ HOME: "/h", PI_CODING_AGENT_DIR: "/a" }), "/a/sessions");
	assert.equal(resolveSessionsRoot({ HOME: "/h" }), "/h/.pi/agent/sessions");
});

test("web dir precedence and pi bin", () => {
	assert.equal(resolveWebDir({ env: { PI_WEB_WEB_DIR: "/env/web" }, webDir: "/cli/web" }), "/cli/web");
	assert.equal(resolveWebDir({ env: { PI_WEB_WEB_DIR: "/env/web" } }), "/env/web");
	assert.ok(defaultWebDir().endsWith("/web/dist"), defaultWebDir());
	assert.equal(resolvePiBin({}), "pi");
	assert.equal(resolvePiBin({ PI_WEB_PI_BIN: "/opt/fake-pi" }), "/opt/fake-pi");
});

test("port and hostname precedence", () => {
	assert.equal(resolveEffectivePort({ env: {}, configPort: 8000, cliPort: 9000 }), 9000);
	assert.equal(resolveEffectivePort({ env: { PI_WEB_PORT: "8800" }, configPort: 8000, cliPort: null }), 8800);
	assert.equal(resolveEffectivePort({ env: {}, configPort: 8000 }), 8000);
	assert.equal(resolveEffectivePort({ env: {} }), 7717);
	assert.equal(resolveEffectivePort({ env: { PI_WEB_PORT: "0" } }), 0);
	assert.equal(resolveEffectivePort({ env: { PI_WEB_PORT: "nope" }, configPort: 8000 }), 8000);
	assert.equal(parsePort("70000"), null);
	assert.equal(parsePort("7717"), 7717);

	assert.equal(resolveEffectiveHost({ env: {}, configHost: "0.0.0.0", cliHost: "127.0.0.2" }), "127.0.0.2");
	assert.equal(resolveEffectiveHost({ env: { PI_WEB_HOST: "localhost" }, configHost: "0.0.0.0" }), "localhost");
	assert.equal(resolveEffectiveHost({ env: { PI_WEB_HOSTNAME: "localhost" } }), "localhost");
	assert.equal(resolveEffectiveHost({ env: {}, configHost: "0.0.0.0" }), "0.0.0.0");
	assert.equal(resolveEffectiveHost({ env: {} }), "0.0.0.0");

	assert.equal(connectHostname("0.0.0.0"), "127.0.0.1");
	assert.equal(connectHostname("127.0.0.1"), "127.0.0.1");
	assert.equal(displayUrl("0.0.0.0", 7717), "http://127.0.0.1:7717");
	assert.equal(displayUrl("::1", 7717), "http://[::1]:7717");
});

test("host and origin checks", () => {
	assert.equal(isAllowedHostHeader("127.0.0.1:7717", "127.0.0.1"), true);
	assert.equal(isAllowedHostHeader("localhost:7717", "127.0.0.1"), true);
	assert.equal(isAllowedHostHeader("[::1]:7717", "127.0.0.1"), true);
	assert.equal(isAllowedHostHeader("myhost:7717", "myhost"), true);
	assert.equal(isAllowedHostHeader("evil.example", "127.0.0.1"), false);
	assert.equal(isAllowedHostHeader("127.0.0.1.evil.example", "127.0.0.1"), false);
	assert.equal(isAllowedHostHeader(undefined, "127.0.0.1"), false);
	assert.equal(isAllowedHostHeader("anything.example", "0.0.0.0"), true);

	assert.equal(isAllowedOrigin(undefined, "127.0.0.1"), true);
	assert.equal(isAllowedOrigin("http://127.0.0.1:7717", "127.0.0.1"), true);
	assert.equal(isAllowedOrigin("http://localhost:7717", "127.0.0.1"), true);
	assert.equal(isAllowedOrigin("https://evil.example", "127.0.0.1"), false);
	assert.equal(isAllowedOrigin("null", "127.0.0.1"), false);
	assert.equal(isAllowedOrigin("ftp://127.0.0.1", "127.0.0.1"), false);
});

test("server.json load/save defaults and perms", () => {
	const dir = makeTempDir("pi-web-config-");
	try {
		const missing = loadServerConfig(dir);
		assert.equal(missing.exists, false);
		assert.equal(missing.config.port, 7717);
		assert.equal(missing.config.hostname, "0.0.0.0");
		assert.equal(missing.config.passwordHash, null);
		assert.ok(!Number.isNaN(Date.parse(missing.config.createdAt)));

		const config = { ...defaultServerConfig(new Date("2025-01-01T00:00:00.000Z")), port: 7799, hostname: "localhost", passwordHash: hashPassword("secret") };
		const path = saveServerConfig(dir, config);
		assert.equal(path, serverConfigPath(dir));
		assert.equal(fileMode(path), 0o600);
		const loaded = loadServerConfig(dir);
		assert.equal(loaded.exists, true);
		assert.deepEqual(loaded.warnings, []);
		assert.deepEqual(loaded.config, config);

		// corrupt file falls back to defaults with a warning
		writeFileSync(path, "{not json", { mode: 0o600 });
		const corrupt = loadServerConfig(dir);
		assert.equal(corrupt.config.port, 7717);
		assert.ok(corrupt.warnings.length > 0);

		// invalid fields warn
		writeFileSync(path, JSON.stringify({ port: "x", hostname: 5, passwordHash: "nope", createdAt: "yesterday" }), { mode: 0o600 });
		const invalid = loadServerConfig(dir);
		assert.equal(invalid.config.port, 7717);
		assert.equal(invalid.config.hostname, "0.0.0.0");
		assert.equal(invalid.config.passwordHash, null);
		assert.ok(invalid.warnings.length >= 3);
	} finally {
		removeDir(dir);
	}
});

test("password hashing with scrypt", () => {
	const hash = hashPassword("correct horse battery staple");
	assert.match(hash, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
	assert.equal(isPasswordHash(hash), true);
	assert.equal(isPasswordHash("plain"), false);
	assert.equal(verifyPasswordHash("correct horse battery staple", hash), true);
	assert.equal(verifyPasswordHash("wrong", hash), false);
	assert.equal(verifyPasswordHash("", hash), false);
	// random salts → different hashes
	assert.notEqual(hashPassword("same"), hashPassword("same"));
	assert.equal(isPasswordHash("scrypt$zz$00"), false);

	const generated = generatePassword();
	assert.ok(generated.length >= 16);
	assert.notEqual(generatePassword(), generated);
});

test("cookie secret derivation is deterministic and password-bound", () => {
	const hash = hashPassword("pw1");
	const s1 = deriveAuthSecret({ passwordHash: hash });
	const s2 = deriveAuthSecret({ passwordHash: hash });
	assert.equal(s1, s2);
	assert.notEqual(s1, deriveAuthSecret({ passwordHash: hashPassword("pw1") }));
	assert.notEqual(s1, deriveAuthSecret({ password: "pw1" }));
	assert.equal(deriveAuthSecret({ password: "pw1" }), deriveAuthSecret({ password: "pw1" }));
	assert.equal(deriveAuthSecret({}), null);
});

test("lock: single instance, stale replacement, release", async () => {
	const dir = makeTempDir("pi-web-lock-");
	try {
		const path = join(dir, "server.lock");
		const first = acquireLock(path);
		assert.equal(first.ok, true);
		if (!first.ok) return;
		assert.equal(readLockPid(path), process.pid);
		const second = acquireLock(path);
		assert.equal(second.ok, false);
		if (!second.ok) assert.equal(second.pid, process.pid);
		first.lock.release();
		assert.equal(existsSync(path), false);

		// stale lock (dead pid)
		writeFileSync(path, "999999\n");
		assert.equal(readLockPid(path), null);
		const third = acquireLock(path);
		assert.equal(third.ok, true);
		if (third.ok) third.lock.release();

		// malformed lock
		writeFileSync(path, "not-a-pid\n");
		const fourth = acquireLock(path);
		assert.equal(fourth.ok, true);
		if (fourth.ok) fourth.lock.release();

		assert.equal(isProcessAlive(process.pid), true);
		assert.equal(isProcessAlive(999999), false);
		assert.equal(isProcessAlive(-1), false);
	} finally {
		removeDir(dir);
	}
});

test("service unit and plist builders", () => {
	const spec = {
		nodePath: "/usr/bin/node",
		cliPath: "/home/me/.pi/agent/extensions/pi-web/server/src/cli.ts",
		home: "/home/me",
		port: 7799,
		host: "127.0.0.1",
		logPath: "/home/me/.pi/agent/pi-web/pi-web.log",
	};
	const unit = buildSystemdUnit(spec);
	assert.match(unit, /^\[Unit\]/);
	assert.match(unit, /Description=pi-web daemon/);
	assert.match(unit, /ExecStart=\/usr\/bin\/node \/home\/me\/\.pi\/agent\/extensions\/pi-web\/server\/src\/cli\.ts start --no-open --port 7799 --host 127\.0\.0\.1/);
	assert.match(unit, /WorkingDirectory=\/home\/me/);
	assert.match(unit, /Environment=XDG_RUNTIME_DIR=\/run\/user\/%U/);
	assert.match(unit, /Restart=on-failure/);
	assert.match(unit, /WantedBy=default\.target/);

	const spaced = buildSystemdUnit({ ...spec, home: "/home/with space", port: null, host: null });
	assert.match(spaced, /WorkingDirectory="\/home\/with space"/);
	assert.ok(!spaced.includes("--port"));

	const plist = buildLaunchdPlist(spec);
	assert.match(plist, /<key>Label<\/key>/);
	assert.match(plist, /<string>com\.pi-web<\/string>/);
	assert.match(plist, /<key>ProgramArguments<\/key>/);
	assert.match(plist, /<string>\/usr\/bin\/node<\/string>/);
	assert.match(plist, /<key>RunAtLoad<\/key>/);
	assert.match(plist, /<string>\/home\/me\/\.pi\/agent\/pi-web\/pi-web\.log<\/string>/);
	assert.ok(plist.trim().endsWith("</plist>"));

	const amp = buildLaunchdPlist({ ...spec, home: "/home/a&b<c>" });
	assert.ok(amp.includes("/home/a&amp;b&lt;c&gt;"));

	assert.equal(systemdUnitPath("/home/me", {}), "/home/me/.config/systemd/user/pi-web.service");
	assert.equal(systemdUnitPath("/home/me", { XDG_CONFIG_HOME: "/cfg" }), "/cfg/systemd/user/pi-web.service");
	assert.equal(launchAgentPath("/Users/me"), "/Users/me/Library/LaunchAgents/com.pi-web.plist");
	void mkdirSync;
	void waitFor;
});

// ---------------------------------------------------------------------------
// CLI launcher cwd policy (`PI_WEB_CLI_CWD_ROOTS` / checkCliCwd)
// ---------------------------------------------------------------------------

test("resolveCliCwdRoots: defaults to $HOME, honors PI_WEB_CLI_CWD_ROOTS and the `any` escape hatch", () => {
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me" }), ["/home/me"]);
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "" }), ["/home/me"]);
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "   " }), ["/home/me"]);
	// delimiter-separated absolute roots (relative entries are ignored)
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "/work:/srv/projects" }), ["/work", "/srv/projects"]);
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "relative:/work" }), ["/work"]);
	// `any` lifts the restriction (alone or next to real roots)
	assert.equal(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "any" }), "any");
	assert.equal(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "/work:ANY" }), "any");
	// nothing usable → home fallback (never "unrestricted")
	assert.deepEqual(resolveCliCwdRoots({ HOME: "/home/me", PI_WEB_CLI_CWD_ROOTS: "relative/only" }), ["/home/me"]);
});

test("checkCliCwd: existing directory inside an allowed root, structured errors otherwise", () => {
	const root = makeTempDir("pi-web-cwd-");
	try {
		const home = join(root, "home");
		const inside = join(home, "proj");
		const outside = join(root, "outside");
		const file = join(home, "note.txt");
		mkdirSync(inside, { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(file, "x");
		const env = { HOME: home };

		assert.deepEqual(checkCliCwd(inside, { env }), { ok: true, cwd: realpathSync(inside) });
		// the root itself is allowed
		assert.deepEqual(checkCliCwd(home, { env }), { ok: true, cwd: realpathSync(home) });

		const bad = checkCliCwd("", { env });
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.equal(bad.code, "invalid_cwd");
		const relative = checkCliCwd("home/proj", { env });
		assert.equal(relative.ok, false);
		if (!relative.ok) assert.equal(relative.code, "invalid_cwd");
		const missing = checkCliCwd(join(home, "nope"), { env });
		assert.equal(missing.ok, false);
		if (!missing.ok) assert.equal(missing.code, "invalid_cwd");
		const notDir = checkCliCwd(file, { env });
		assert.equal(notDir.ok, false);
		if (!notDir.ok) assert.equal(notDir.code, "invalid_cwd");
		const notString = checkCliCwd(undefined, { env });
		assert.equal(notString.ok, false);
		if (!notString.ok) assert.equal(notString.code, "invalid_cwd");

		const denied = checkCliCwd(outside, { env });
		assert.equal(denied.ok, false);
		if (!denied.ok) {
			assert.equal(denied.code, "cwd_not_allowed");
			assert.match(denied.message, /outside the allowed roots/);
		}

		// configuring the roots opens the directory up
		assert.deepEqual(checkCliCwd(outside, { env: { ...env, PI_WEB_CLI_CWD_ROOTS: root } }), {
			ok: true,
			cwd: realpathSync(outside),
		});
		// `any` opens everything that exists
		assert.deepEqual(checkCliCwd(outside, { env: { ...env, PI_WEB_CLI_CWD_ROOTS: "any" } }), {
			ok: true,
			cwd: realpathSync(outside),
		});
		// `any` still refuses a directory that does not exist
		const anyMissing = checkCliCwd(join(root, "gone"), { env: { ...env, PI_WEB_CLI_CWD_ROOTS: "any" } });
		assert.equal(anyMissing.ok, false);
		if (!anyMissing.ok) assert.equal(anyMissing.code, "invalid_cwd");

		// a symlink pointing outside the root is judged by its realpath
		const link = join(home, "escape");
		symlinkSync(outside, link);
		const escaped = checkCliCwd(link, { env });
		assert.equal(escaped.ok, false);
		if (!escaped.ok) assert.equal(escaped.code, "cwd_not_allowed");

		// a directory name carrying CR/LF is refused here (400 invalid_cwd), not
		// later by the tmux argv builder (500 launch_failed)
		const newlineDir = join(home, "line1\nline2");
		mkdirSync(newlineDir, { recursive: true });
		const newline = checkCliCwd(newlineDir, { env });
		assert.equal(newline.ok, false);
		if (!newline.ok) assert.equal(newline.code, "invalid_cwd");
		const cr = checkCliCwd(join(home, "a\rb"), { env });
		assert.equal(cr.ok, false);
		if (!cr.ok) assert.equal(cr.code, "invalid_cwd");
	} finally {
		removeDir(root);
	}
});

test("isPathInside compares resolved boundaries, not string prefixes", () => {
	assert.equal(isPathInside("/home/me", "/home/me"), true);
	assert.equal(isPathInside("/home/me", "/home/me/proj"), true);
	assert.equal(isPathInside("/home/me", "/home/me-other/proj"), false);
	assert.equal(isPathInside("/", "/anything"), true);
	assert.equal(isPathInside("/home/me/", "/home/me/proj"), true);
	assert.equal(isPathInside("/home/me/proj", "/home/me"), false);
	assert.equal(realPathOrResolved("/definitely/not/./here/x/../y"), "/definitely/not/here/y");
});
