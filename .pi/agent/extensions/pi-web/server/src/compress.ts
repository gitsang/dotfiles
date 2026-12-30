/**
 * Response compression negotiation (gzip).
 *
 * Only non-streaming responses are compressed: JSON API payloads (`sendJson`)
 * and static / plugin asset files (`streamFile`). SSE streams (`beginSse` and
 * the plugin stream client) are never compressed — a gzip stream buffers, which
 * would delay or break incremental frames.
 *
 * Pure module: no I/O, no Node http imports, so `node --test` can run it.
 */

/** Payloads below this size are not worth the gzip header + CPU. */
export const GZIP_MIN_BYTES = 1024;

/**
 * Upper bound for in-memory compression: bigger files (maps, media) are served
 * as-is instead of being buffered into one buffer.
 */
export const GZIP_MAX_BYTES = 8 * 1024 * 1024;

/** Content types worth compressing (text-ish); images/video/fonts are not. */
const COMPRESSIBLE_TYPE_PREFIXES = [
	"application/json",
	"application/javascript",
	"application/xml",
	"application/wasm",
	"image/svg+xml",
	"text/",
];

/** Parsed `Accept-Encoding` entry: coding name + quality (default 1). */
interface Coding {
	name: string;
	q: number;
}

function parseAcceptEncoding(header: string | string[] | undefined): Coding[] {
	const raw = Array.isArray(header) ? header.join(",") : typeof header === "string" ? header : "";
	if (!raw.trim()) return [];
	const out: Coding[] = [];
	for (const part of raw.split(",")) {
		const [rawName, ...params] = part.split(";");
		const name = rawName.trim().toLowerCase();
		if (!name) continue;
		let q = 1;
		for (const param of params) {
			if (!/^\s*q\s*=/i.test(param)) continue;
			const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
			// A present but unparseable q counts as "not acceptable".
			const value = match ? Number(match[1]) : 0;
			q = Number.isFinite(value) ? value : 0;
		}
		out.push({ name, q });
	}
	return out;
}

/**
 * Whether the client accepts gzip. An explicit `gzip` entry wins (so
 * `gzip;q=0` means no), otherwise `*` applies; identity-only headers (`identity`,
 * or nothing at all) mean no.
 */
export function acceptsGzip(header: string | string[] | undefined): boolean {
	const codings = parseAcceptEncoding(header);
	const explicit = codings.find((coding) => coding.name === "gzip" || coding.name === "x-gzip");
	if (explicit) return explicit.q > 0;
	const wildcard = codings.find((coding) => coding.name === "*");
	return Boolean(wildcard && wildcard.q > 0);
}

/** Whether a response content type is worth compressing. */
export function isCompressibleContentType(contentType: string): boolean {
	const base = contentType.split(";")[0].trim().toLowerCase();
	if (!base) return false;
	// SSE must never be compressed: a gzip stream buffers and would delay or
	// break the incremental `event:`/`data:` frames.
	if (base === "text/event-stream") return false;
	return COMPRESSIBLE_TYPE_PREFIXES.some((prefix) => base.startsWith(prefix));
}

export interface GzipDecision {
	acceptEncoding: string | string[] | undefined;
	contentType: string;
	/** Uncompressed byte length. */
	size: number;
	/** True when the body is already content-encoded (never double-compress). */
	alreadyEncoded?: boolean;
}

/** Whether a response should be gzipped: negotiated, text-ish and worth it. */
export function shouldGzip(options: GzipDecision): boolean {
	if (options.alreadyEncoded) return false;
	if (!Number.isFinite(options.size) || options.size < GZIP_MIN_BYTES || options.size > GZIP_MAX_BYTES) return false;
	if (!isCompressibleContentType(options.contentType)) return false;
	return acceptsGzip(options.acceptEncoding);
}
