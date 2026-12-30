import test from "node:test";
import assert from "node:assert/strict";
import { GZIP_MAX_BYTES, GZIP_MIN_BYTES, acceptsGzip, isCompressibleContentType, shouldGzip } from "../src/compress.ts";

test("acceptsGzip: explicit gzip, q-values, wildcard and absent headers", () => {
	assert.equal(acceptsGzip("gzip"), true);
	assert.equal(acceptsGzip("gzip, deflate, br"), true);
	assert.equal(acceptsGzip("GZIP"), true);
	assert.equal(acceptsGzip("x-gzip"), true);
	assert.equal(acceptsGzip("gzip;q=0.5"), true);
	assert.equal(acceptsGzip("gzip; q=0.5"), true);
	assert.equal(acceptsGzip("gzip;q=0"), false);
	assert.equal(acceptsGzip("gzip;q=0.000"), false);
	assert.equal(acceptsGzip("deflate, gzip;q=0"), false);
	// Explicit gzip beats the wildcard.
	assert.equal(acceptsGzip("*, gzip;q=0"), false);
	assert.equal(acceptsGzip("*"), true);
	assert.equal(acceptsGzip("*;q=0"), false);
	assert.equal(acceptsGzip("deflate, br"), false);
	assert.equal(acceptsGzip("identity"), false);
	assert.equal(acceptsGzip(""), false);
	assert.equal(acceptsGzip(undefined), false);
	assert.equal(acceptsGzip([]), false);
	// Node allows repeated headers as an array.
	assert.equal(acceptsGzip(["deflate", "gzip"]), true);
	assert.equal(acceptsGzip(["deflate", "br"]), false);
	// Malformed q falls back to "not acceptable" instead of throwing.
	assert.equal(acceptsGzip("gzip;q=abc"), false);
});

test("isCompressibleContentType: text-ish types only", () => {
	assert.equal(isCompressibleContentType("application/json; charset=utf-8"), true);
	assert.equal(isCompressibleContentType("text/javascript; charset=utf-8"), true);
	assert.equal(isCompressibleContentType("text/css; charset=utf-8"), true);
	assert.equal(isCompressibleContentType("text/html; charset=utf-8"), true);
	assert.equal(isCompressibleContentType("image/svg+xml"), true);
	assert.equal(isCompressibleContentType("application/wasm"), true);
	assert.equal(isCompressibleContentType("image/png"), false);
	assert.equal(isCompressibleContentType("application/octet-stream"), false);
	assert.equal(isCompressibleContentType(""), false);
	// SSE must never be compressed (it has to flush frame by frame).
	assert.equal(isCompressibleContentType("text/event-stream; charset=utf-8"), false);
});

test("shouldGzip: negotiation + size + type + already-encoded", () => {
	const base = { acceptEncoding: "gzip", contentType: "application/json; charset=utf-8", size: 2048 };
	assert.equal(shouldGzip(base), true);
	assert.equal(shouldGzip({ ...base, acceptEncoding: undefined }), false);
	assert.equal(shouldGzip({ ...base, acceptEncoding: "br" }), false);
	assert.equal(shouldGzip({ ...base, size: GZIP_MIN_BYTES - 1 }), false);
	assert.equal(shouldGzip({ ...base, size: GZIP_MIN_BYTES }), true);
	assert.equal(shouldGzip({ ...base, size: GZIP_MAX_BYTES + 1 }), false);
	assert.equal(shouldGzip({ ...base, size: GZIP_MAX_BYTES }), true);
	assert.equal(shouldGzip({ ...base, contentType: "image/png" }), false);
	assert.equal(shouldGzip({ ...base, alreadyEncoded: true }), false);
	assert.equal(shouldGzip({ ...base, size: Number.NaN }), false);
	// A 438 KB bundle gzips down to ~137 KB (4G win), so it is in range.
	assert.equal(shouldGzip({ ...base, contentType: "text/javascript; charset=utf-8", size: 437_975 }), true);
});
