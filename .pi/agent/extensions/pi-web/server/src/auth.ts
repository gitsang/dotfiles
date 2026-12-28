/**
 * Authentication: password verification, signed cookie tokens, Bearer tokens
 * and failed-login rate limiting.
 *
 * Cookie: `pi_web=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`
 * Token:  `v1.<expEpochSec>.<nonceHex>.<hmacSha256Hex>`
 * Bearer: `Authorization: Bearer <password-or-token>` (CLI/tests).
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { safeEqual, verifyPasswordHash } from "./config.ts";

export const COOKIE_NAME = "pi_web";
export const COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;
export const DEFAULT_AUTH_MAX_FAILURES = 10;
export const DEFAULT_AUTH_WINDOW_MS = 60_000;

export interface AuthManagerOptions {
	/** scrypt hash from server.json (may be null when an override password is used). */
	passwordHash: string | null;
	/** Env/CLI password override for this run (takes precedence over the stored hash). */
	password?: string | null;
	/** HMAC secret for cookie tokens (derived from the password material). */
	secret: string;
	maxFailures?: number;
	windowMs?: number;
	now?: () => number;
}

export type AuthAttemptResult =
	| { ok: true; cookie: string; token: string }
	| { ok: false; status: 401 | 429; error: string };

export class AuthManager {
	private readonly passwordHash: string | null;
	private readonly overridePassword: string | null;
	private readonly secret: string;
	private readonly now: () => number;
	private readonly maxFailures: number;
	private readonly windowMs: number;
	private readonly failures = new Map<string, number[]>();

	readonly passwordRequired = true;

	constructor(options: AuthManagerOptions) {
		this.passwordHash = options.passwordHash ?? null;
		this.overridePassword = options.password && options.password.length > 0 ? options.password : null;
		this.secret = options.secret;
		this.now = options.now ?? Date.now;
		this.maxFailures = options.maxFailures ?? DEFAULT_AUTH_MAX_FAILURES;
		this.windowMs = options.windowMs ?? DEFAULT_AUTH_WINDOW_MS;
	}

	verifyPassword(password: string): boolean {
		if (typeof password !== "string" || password.length === 0) return false;
		if (this.overridePassword !== null) return safeEqual(password, this.overridePassword);
		if (this.passwordHash !== null) return verifyPasswordHash(password, this.passwordHash);
		return false;
	}

	// -----------------------------------------------------------------------
	// Tokens / cookies
	// -----------------------------------------------------------------------

	issueToken(nowMs: number = this.now()): string {
		const exp = Math.floor(nowMs / 1000) + COOKIE_MAX_AGE_SEC;
		const nonce = randomBytes(12).toString("hex");
		const payload = `v1.${exp}.${nonce}`;
		const sig = this.sign(payload);
		return `${payload}.${sig}`;
	}

	verifyToken(token: string, nowMs: number = this.now()): boolean {
		if (typeof token !== "string" || token.length === 0 || token.length > 512) return false;
		const parts = token.split(".");
		if (parts.length !== 4) return false;
		const [version, expRaw, nonce, sig] = parts;
		if (version !== "v1") return false;
		if (!/^\d{1,12}$/.test(expRaw) || !/^[0-9a-f]{8,128}$/.test(nonce)) return false;
		const exp = Number.parseInt(expRaw, 10);
		if (!Number.isFinite(exp) || exp * 1000 <= nowMs) return false;
		const expected = this.sign(`${version}.${expRaw}.${nonce}`);
		if (expected.length !== sig.length) return false;
		try {
			return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(sig, "utf8"));
		} catch {
			return false;
		}
	}

	cookieHeader(token: string): string {
		return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}`;
	}

	clearCookieHeader(): string {
		return `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
	}

	// -----------------------------------------------------------------------
	// Request authentication
	// -----------------------------------------------------------------------

	isAuthenticated(headers: { cookie?: string | undefined; authorization?: string | undefined }): boolean {
		const token = parseCookie(headers.cookie, COOKIE_NAME);
		if (token && this.verifyToken(token)) return true;
		const bearer = parseBearer(headers.authorization);
		if (!bearer) return false;
		if (this.verifyToken(bearer)) return true;
		return this.verifyPassword(bearer);
	}

	// -----------------------------------------------------------------------
	// Login with rate limiting
	// -----------------------------------------------------------------------

	attemptLogin(password: string, ip: string): AuthAttemptResult {
		const nowMs = this.now();
		if (this.isRateLimited(ip, nowMs)) return { ok: false, status: 429, error: "rate_limited" };
		if (this.verifyPassword(password)) {
			this.failures.delete(ip);
			const token = this.issueToken(nowMs);
			return { ok: true, token, cookie: this.cookieHeader(token) };
		}
		this.recordFailure(ip, nowMs);
		return { ok: false, status: 401, error: "invalid_password" };
	}

	isRateLimited(ip: string, nowMs: number = this.now()): boolean {
		const list = this.prune(ip, nowMs);
		return list.length >= this.maxFailures;
	}

	private recordFailure(ip: string, nowMs: number): void {
		const list = this.prune(ip, nowMs);
		list.push(nowMs);
		this.failures.set(ip, list);
	}

	private prune(ip: string, nowMs: number): number[] {
		const list = this.failures.get(ip) ?? [];
		const cutoff = nowMs - this.windowMs;
		const kept = list.filter((ts) => ts > cutoff);
		if (kept.length === 0) this.failures.delete(ip);
		else this.failures.set(ip, kept);
		return kept;
	}

	private sign(payload: string): string {
		return createHmac("sha256", this.secret).update(payload).digest("hex");
	}
}

export function parseCookie(header: string | undefined, name: string): string | null {
	if (typeof header !== "string" || header.length === 0) return null;
	for (const part of header.split(";")) {
		const idx = part.indexOf("=");
		if (idx === -1) continue;
		const key = part.slice(0, idx).trim();
		if (key !== name) continue;
		const value = part.slice(idx + 1).trim();
		return value.length > 0 ? value : null;
	}
	return null;
}

export function parseBearer(header: string | undefined): string | null {
	if (typeof header !== "string") return null;
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	if (!match) return null;
	const value = match[1].trim();
	return value.length > 0 ? value : null;
}
