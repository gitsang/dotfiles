/**
 * Shared plumbing for the pi-nonchat-models extension.
 *
 * Config: ~/.pi/agent/nonchat-models.json
 * {
 *   "providers": {
 *     "<provider id>": {
 *       "name": "…",                          // optional display name
 *       "baseUrl": "https://…/v1",
 *       "auth": { "env": "MY_API_KEY", "storedProvider": "twin" },   // env first, then auth.json
 *       "models": [
 *         { "type": "classifier", "implementation": "chat-classify",
 *           "id": "…", "name": "…", "input": ["text","image"],
 *           "contextWindow": 1000000,
 *           "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } },
 *         { "type": "image", "implementation": "images-generations",
 *           "id": "…", "name": "…", "input": ["text"], "output": ["image"], "cost": { … } }
 *       ]
 *     }
 *   },
 *   "extendProviders": {
 *     "<provider id>": {
 *       "name": "…",                          // optional display name
 *       "baseUrl": "http://host:8002",        // required; scheme, host and port (no /v1 — implementation appends the path)
 *       "auth": { … },                         // optional; when unset, no Authorization header is sent
 *       "models": [
 *         { "type": "audio", "capability": "asr", "implementation": "openai-transcriptions",
 *           "id": "SenseVoiceSmall", "name": "…" }   // optional "baseUrl" overrides the provider's
 *       ]
 *     }
 *   }
 * }
 *
 * `providers` models are exposed as pi models (classifier / image);
 * `extendProviders` models are exposed as pi tools (see extend-models.ts).
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";

export const CONFIG_PATH = join(homedir(), ".pi", "agent", "nonchat-models.json");

export interface RequestOptions {
	apiKey?: string;
	headers?: Record<string, string>;
	fetch?: typeof fetch;
	signal?: AbortSignal;
	timeoutMs?: number;
	onPayload?: (payload: unknown, model: unknown) => Promise<unknown> | unknown;
	onResponse?: (response: { status: number; headers: Record<string, string> }, model: unknown) => Promise<void> | void;
}

export interface ProviderAuthConfig {
	/** Environment variable holding the API key. */
	env?: string;
	/** Twin provider whose stored key in ~/.pi/agent/auth.json is reused. */
	storedProvider?: string;
}

export interface CostRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export interface ModelEntry {
	type: "classifier" | "image";
	/** Key into the classifier/image implementation registries. */
	implementation: string;
	id: string;
	name?: string;
	input?: ("text" | "image")[];
	output?: ("text" | "image")[];
	contextWindow?: number;
	cost?: CostRates;
}

export interface ProviderEntry {
	id: string;
	name?: string;
	baseUrl: string;
	auth?: ProviderAuthConfig;
	models: ModelEntry[];
}

export interface ExtendModelEntry {
	/** Free-form kind (e.g. "audio"); not restricted here, the implementation registry interprets it. */
	type: string;
	/** Optional capability tag (e.g. "asr" | "tts"); checked against the implementation when present. */
	capability?: string;
	/** Key into the extend-models implementation registry. */
	implementation: string;
	id: string;
	name?: string;
	/** Full base URL override for this model; when unset the provider's baseUrl is used. */
	baseUrl?: string;
	[key: string]: unknown;
}

/** A provider entry from the `extendProviders` section (tools instead of pi models). */
export interface ExtendProviderEntry {
	id: string;
	name?: string;
	baseUrl: string;
	/** Optional; when unset the implementation sends no Authorization header. */
	auth?: ProviderAuthConfig;
	models: ExtendModelEntry[];
}

// -----------------------------------------------------------------------------
// Credentials
// -----------------------------------------------------------------------------

function storedKey(providerId: string): string | undefined {
	try {
		const path = join(homedir(), ".pi", "agent", "auth.json");
		const entry = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)[providerId];
		if (typeof entry === "string") return entry;
		if (entry && typeof entry === "object" && typeof (entry as { key?: unknown }).key === "string") {
			return (entry as { key: string }).key;
		}
	} catch {
		// No auth.json yet; fall through.
	}
	return undefined;
}

/** Resolve an API key if one is configured (env var first, then the twin provider's stored credential). Never throws. */
export function optionalAuthKey(auth: ProviderAuthConfig | undefined, providerId: string): string | undefined {
	const envVar = auth?.env;
	const fromEnv = envVar ? process.env[envVar] : undefined;
	if (fromEnv) return fromEnv;
	return storedKey(auth?.storedProvider ?? providerId);
}

/** Resolve an API key: env var first, then the twin provider's stored credential. */
export function authKey(auth: ProviderAuthConfig | undefined, providerId: string): string {
	const key = optionalAuthKey(auth, providerId);
	if (key) return key;
	const envVar = auth?.env;
	if (envVar) return `$${envVar}`;
	const twin = auth?.storedProvider ?? providerId;
	throw new Error(
		`No API key for provider "${providerId}": set ${envVar ?? "<auth.env>"} or store a credential for "${twin}" via /login`,
	);
}

// -----------------------------------------------------------------------------
// Config file
// -----------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function readConfigJson(configPath: string): unknown {
	let raw: string;
	try {
		raw = readFileSync(configPath, "utf8");
	} catch {
		throw new Error(`Missing config file: ${configPath}`);
	}
	try {
		return JSON.parse(raw) as unknown;
	} catch (error) {
		throw new Error(`Invalid JSON in ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export function readProviders(configPath: string = CONFIG_PATH): ProviderEntry[] {
	const parsed = readConfigJson(configPath);
	const providers = isRecord(parsed) ? parsed.providers : undefined;
	if (!isRecord(providers)) throw new Error(`${configPath} must contain a "providers" object`);
	const entries: ProviderEntry[] = [];
	for (const [id, rawEntry] of Object.entries(providers)) {
		if (!isRecord(rawEntry) || typeof rawEntry.baseUrl !== "string" || !Array.isArray(rawEntry.models)) {
			throw new Error(`${configPath}: provider "${id}" needs baseUrl and a models array`);
		}
		const models: ModelEntry[] = [];
		for (const rawModel of rawEntry.models) {
			if (!isRecord(rawModel) || typeof rawModel.id !== "string") {
				throw new Error(`${configPath}: provider "${id}" has a model without an "id"`);
			}
			if (rawModel.type !== "classifier" && rawModel.type !== "image") {
				throw new Error(`${configPath}: provider "${id}" model "${rawModel.id}" needs type "classifier" or "image"`);
			}
			if (typeof rawModel.implementation !== "string" || !rawModel.implementation) {
				throw new Error(`${configPath}: provider "${id}" model "${rawModel.id}" needs an "implementation"`);
			}
			models.push(rawModel as unknown as ModelEntry);
		}
		entries.push({
			id,
			name: typeof rawEntry.name === "string" ? rawEntry.name : undefined,
			baseUrl: rawEntry.baseUrl,
			auth: isRecord(rawEntry.auth) ? (rawEntry.auth as unknown as ProviderAuthConfig) : undefined,
			models,
		});
	}
	return entries;
}

/**
 * Read the `extendProviders` section. Unlike `providers`, model `type` is not
 * restricted here: each model only has to name an `implementation` from the
 * extend-models registry. A config without the section returns an empty list.
 */
export function readExtendProviders(configPath: string = CONFIG_PATH): ExtendProviderEntry[] {
	const parsed = readConfigJson(configPath);
	const providers = isRecord(parsed) ? parsed.extendProviders : undefined;
	if (providers === undefined) return [];
	if (!isRecord(providers)) throw new Error(`${configPath}: "extendProviders" must be an object`);
	const entries: ExtendProviderEntry[] = [];
	for (const [id, rawEntry] of Object.entries(providers)) {
		if (!isRecord(rawEntry) || typeof rawEntry.baseUrl !== "string" || !Array.isArray(rawEntry.models)) {
			throw new Error(`${configPath}: extendProviders "${id}" needs baseUrl and a models array`);
		}
		const models: ExtendModelEntry[] = [];
		for (const rawModel of rawEntry.models) {
			if (!isRecord(rawModel) || typeof rawModel.id !== "string" || !rawModel.id) {
				throw new Error(`${configPath}: extendProviders "${id}" has a model without an "id"`);
			}
			if (typeof rawModel.type !== "string" || !rawModel.type) {
				throw new Error(`${configPath}: extendProviders "${id}" model "${rawModel.id}" needs a "type"`);
			}
			if (typeof rawModel.implementation !== "string" || !rawModel.implementation) {
				throw new Error(`${configPath}: extendProviders "${id}" model "${rawModel.id}" needs an "implementation"`);
			}
			if (rawModel.capability !== undefined && typeof rawModel.capability !== "string") {
				throw new Error(`${configPath}: extendProviders "${id}" model "${rawModel.id}" has a non-string "capability"`);
			}
			if (rawModel.baseUrl !== undefined && typeof rawModel.baseUrl !== "string") {
				throw new Error(`${configPath}: extendProviders "${id}" model "${rawModel.id}" has a non-string "baseUrl"`);
			}
			models.push(rawModel as unknown as ExtendModelEntry);
		}
		entries.push({
			id,
			name: typeof rawEntry.name === "string" ? rawEntry.name : undefined,
			baseUrl: rawEntry.baseUrl,
			auth: isRecord(rawEntry.auth) ? (rawEntry.auth as unknown as ProviderAuthConfig) : undefined,
			models,
		});
	}
	return entries;
}

// -----------------------------------------------------------------------------
// HTTP
// -----------------------------------------------------------------------------

export function isAborted(error: unknown, options?: RequestOptions): boolean {
	return options?.signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
}

function headersToRecord(headers: Headers): Record<string, string> {
	const record: Record<string, string> = {};
	headers.forEach((value, key) => (record[key] = value));
	return record;
}

export async function postJson(
	model: { provider: string; baseUrl: string },
	path: string,
	payload: Record<string, unknown>,
	options?: RequestOptions,
): Promise<unknown> {
	const apiKey = options?.apiKey;
	if (!apiKey) throw new Error(`No API key for provider: ${model.provider}`);
	let body = payload;
	const replaced = await options?.onPayload?.(body, model);
	if (replaced !== undefined) body = replaced as Record<string, unknown>;
	const fetchImpl = options?.fetch ?? fetch;
	const response = await fetchImpl(`${model.baseUrl.replace(/\/+$/u, "")}${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${apiKey}`,
			...options?.headers,
		},
		body: JSON.stringify(body),
		signal: options?.signal,
	});
	await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);
	const text = await response.text();
	if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${text.slice(0, 2000)}`);
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new Error(`Unexpected non-JSON response: ${text.slice(0, 500)}`);
	}
}

export interface RawRequestOptions {
	method?: string;
	/** Do not pass Content-Type for FormData bodies (fetch sets the boundary). */
	headers?: Record<string, string>;
	body?: RequestInit["body"];
	/** Abort the request after this many milliseconds (combined with `signal`). */
	timeoutMs?: number;
	signal?: AbortSignal;
	fetch?: typeof fetch;
}

export interface RawResponse {
	/** The URL actually requested, kept for error messages and tool details. */
	url: string;
	status: number;
	statusText: string;
	ok: boolean;
	headers: Record<string, string>;
	bytes: Buffer;
}

/**
 * Send one request and read the whole body as bytes. Used by the extend tools,
 * whose requests are not always JSON (multipart uploads, binary audio
 * responses). JSON `postJson` above stays as-is for the model APIs.
 */
export async function requestRaw(url: string, options?: RawRequestOptions): Promise<RawResponse> {
	const signals: AbortSignal[] = [];
	if (options?.signal) signals.push(options.signal);
	if (options?.timeoutMs !== undefined && options.timeoutMs > 0) signals.push(AbortSignal.timeout(options.timeoutMs));
	const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
	const fetchImpl = options?.fetch ?? fetch;
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: options?.method ?? "GET",
			headers: options?.headers,
			body: options?.body,
			signal,
		});
	} catch (error) {
		const name = error instanceof Error ? error.name : "";
		const message = error instanceof Error ? error.message : String(error);
		if (name === "TimeoutError") {
			throw new Error(`Request to ${url} timed out after ${options?.timeoutMs}ms`);
		}
		throw new Error(`Request to ${url} failed: ${message}`);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	return {
		url,
		status: response.status,
		statusText: response.statusText,
		ok: response.ok,
		headers: headersToRecord(response.headers),
		bytes,
	};
}

// -----------------------------------------------------------------------------
// Small helpers
// -----------------------------------------------------------------------------

export function clamp01(value: unknown, fallback = 0): number {
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(1, Math.max(0, n));
}

export function usageFromOpenAI(raw: unknown, cost: CostRates): Usage | undefined {
	if (!isRecord(raw)) return undefined;
	const promptTokens = typeof raw.prompt_tokens === "number" ? raw.prompt_tokens : 0;
	const completionTokens = typeof raw.completion_tokens === "number" ? raw.completion_tokens : 0;
	const details = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : {};
	const cacheWrite = typeof details.cache_write_tokens === "number" ? details.cache_write_tokens : 0;
	const reportedCached = typeof details.cached_tokens === "number" ? details.cached_tokens : 0;
	const cacheRead = cacheWrite > 0 ? Math.max(0, reportedCached - cacheWrite) : reportedCached;
	const input = Math.max(0, promptTokens - cacheRead - cacheWrite);
	const perMillion = (rate: number, tokens: number) => (rate / 1_000_000) * tokens;
	const costTotal = {
		input: perMillion(cost.input, input),
		output: perMillion(cost.output, completionTokens),
		cacheRead: perMillion(cost.cacheRead, cacheRead),
		cacheWrite: perMillion(cost.cacheWrite, cacheWrite),
		total: 0,
	};
	costTotal.total = costTotal.input + costTotal.output + costTotal.cacheRead + costTotal.cacheWrite;
	return {
		input,
		output: completionTokens,
		cacheRead,
		cacheWrite,
		totalTokens: input + completionTokens + cacheRead + cacheWrite,
		cost: costTotal,
	};
}
