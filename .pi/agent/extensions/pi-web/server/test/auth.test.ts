import test from "node:test";
import assert from "node:assert/strict";
import { AuthManager, COOKIE_MAX_AGE_SEC, COOKIE_NAME, parseBearer, parseCookie } from "../src/auth.ts";
import { hashPassword } from "../src/config.ts";

function makeAuth(overrides: Partial<ConstructorParameters<typeof AuthManager>[0]> = {}): AuthManager {
	const passwordHash = overrides.passwordHash ?? hashPassword("hunter2");
	return new AuthManager({
		passwordHash,
		password: overrides.password ?? null,
		secret: overrides.secret ?? "test-secret",
		now: overrides.now,
		maxFailures: overrides.maxFailures,
		windowMs: overrides.windowMs,
	});
}

test("password verification with stored scrypt hash", () => {
	const auth = makeAuth();
	assert.equal(auth.passwordRequired, true);
	assert.equal(auth.verifyPassword("hunter2"), true);
	assert.equal(auth.verifyPassword("wrong"), false);
	assert.equal(auth.verifyPassword(""), false);
});

test("env/CLI override password takes precedence over the stored hash", () => {
	const auth = makeAuth({ password: "override-pw" });
	assert.equal(auth.verifyPassword("override-pw"), true);
	assert.equal(auth.verifyPassword("hunter2"), false);
});

test("signed cookie token issue/verify", () => {
	let now = 1_700_000_000_000;
	const auth = makeAuth({ now: () => now });
	const token = auth.issueToken();
	assert.match(token, /^v1\.\d+\.[0-9a-f]+\.[0-9a-f]+$/);
	assert.equal(auth.verifyToken(token), true);

	// cookie header attributes
	const cookie = auth.cookieHeader(token);
	assert.match(cookie, new RegExp(`^${COOKIE_NAME}=${token.replace(/\./g, "\\.")}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}$`));
	assert.match(auth.clearCookieHeader(), /^pi_web=; .*Max-Age=0$/);

	// tampered token
	const parts = token.split(".");
	const tampered = [parts[0], String(Number(parts[1]) + 1), parts[2], parts[3]].join(".");
	assert.equal(auth.verifyToken(tampered), false);
	assert.equal(auth.verifyToken(token.slice(0, -2) + "00"), false);
	assert.equal(auth.verifyToken("garbage"), false);
	assert.equal(auth.verifyToken("v1.1.aa.bb"), false);

	// expired
	now += (COOKIE_MAX_AGE_SEC + 1) * 1000;
	assert.equal(auth.verifyToken(token), false);

	// different secret
	const other = makeAuth({ secret: "other-secret", now: () => now });
	assert.equal(other.verifyToken(auth.issueToken(now)), false);
});

test("cookie parsing and request authentication", () => {
	const auth = makeAuth({ password: "pw" });
	const token = auth.issueToken();
	assert.equal(parseCookie(`a=1; pi_web=${token}; b=2`, "pi_web"), token);
	assert.equal(parseCookie("a=1", "pi_web"), null);
	assert.equal(parseCookie(undefined, "pi_web"), null);
	assert.equal(parseBearer("Bearer abc"), "abc");
	assert.equal(parseBearer("bearer  abc  "), "abc");
	assert.equal(parseBearer("Basic abc"), null);
	assert.equal(parseBearer(undefined), null);

	assert.equal(auth.isAuthenticated({}), false);
	assert.equal(auth.isAuthenticated({ cookie: `pi_web=${token}` }), true);
	assert.equal(auth.isAuthenticated({ cookie: "pi_web=bad" }), false);
	assert.equal(auth.isAuthenticated({ authorization: `Bearer ${token}` }), true);
	assert.equal(auth.isAuthenticated({ authorization: "Bearer pw" }), true);
	assert.equal(auth.isAuthenticated({ authorization: "Bearer nope" }), false);
	assert.equal(auth.isAuthenticated({ cookie: "other=1", authorization: "Bearer pw" }), true);
});

test("login attempt: success issues cookie, failure is 401", () => {
	const auth = makeAuth();
	const ok = auth.attemptLogin("hunter2", "127.0.0.1");
	assert.equal(ok.ok, true);
	if (ok.ok) {
		assert.equal(auth.verifyToken(ok.token), true);
		assert.ok(ok.cookie.startsWith(`${COOKIE_NAME}=`));
		assert.equal(auth.isAuthenticated({ cookie: ok.cookie.split(";")[0] }), true);
	}
	const bad = auth.attemptLogin("wrong", "127.0.0.1");
	assert.equal(bad.ok, false);
	if (!bad.ok) {
		assert.equal(bad.status, 401);
		assert.equal(bad.error, "invalid_password");
	}
});

test("rate limiting failed attempts per IP", () => {
	let now = 1_700_000_000_000;
	const auth = makeAuth({ now: () => now, maxFailures: 3, windowMs: 60_000 });
	for (let i = 0; i < 3; i += 1) {
		const res = auth.attemptLogin("wrong", "10.0.0.1");
		assert.equal(res.ok, false);
		if (!res.ok) assert.equal(res.status, 401);
	}
	const limited = auth.attemptLogin("wrong", "10.0.0.1");
	assert.equal(limited.ok, false);
	if (!limited.ok) {
		assert.equal(limited.status, 429);
		assert.equal(limited.error, "rate_limited");
	}
	// even the right password is blocked while rate limited
	const blockedGood = auth.attemptLogin("hunter2", "10.0.0.1");
	assert.equal(blockedGood.ok, false);
	// other IPs are unaffected
	const other = auth.attemptLogin("hunter2", "10.0.0.2");
	assert.equal(other.ok, true);

	// after the window passes, the block clears
	now += 61_000;
	const afterWindow = auth.attemptLogin("hunter2", "10.0.0.1");
	assert.equal(afterWindow.ok, true);

	// success resets failure counter
	for (let i = 0; i < 2; i += 1) auth.attemptLogin("wrong", "10.0.0.3");
	assert.equal(auth.attemptLogin("hunter2", "10.0.0.3").ok, true);
	for (let i = 0; i < 2; i += 1) auth.attemptLogin("wrong", "10.0.0.3");
	const afterReset = auth.attemptLogin("wrong", "10.0.0.3");
	assert.equal(afterReset.ok, false);
	if (!afterReset.ok) assert.equal(afterReset.status, 401);
});
