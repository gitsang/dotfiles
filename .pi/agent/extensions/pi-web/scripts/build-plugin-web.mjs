#!/usr/bin/env node
/**
 * Builds a pi-web plugin's web facet: `<plugin-dir>/web.tsx` -> `<plugin-dir>/web.js`.
 *
 * Shared React platform modules are externalized so the browser import map
 * supplied by pi-web resolves them to the host's single React instance.
 *
 * Usage: node scripts/build-plugin-web.mjs <plugin-dir> [more-plugin-dirs...]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROLLDOWN_ENTRY = resolve(HERE, "../web/node_modules/rolldown/dist/index.mjs");
const EXTERNAL = [/^react$/, /^react\//, /^react-dom$/, /^react-dom\//];

async function loadRolldown() {
	if (!existsSync(ROLLDOWN_ENTRY)) {
		throw new Error(`rolldown not found at ${ROLLDOWN_ENTRY}; run npm install in pi-web/web first`);
	}
	const mod = await import(pathToFileURL(ROLLDOWN_ENTRY).href);
	if (typeof mod.rolldown !== "function") throw new Error("rolldown API missing");
	return mod.rolldown;
}

async function buildPluginDir(rolldown, rawDir) {
	const dir = resolve(rawDir);
	const input = join(dir, "web.tsx");
	const output = join(dir, "web.js");
	if (!existsSync(input)) throw new Error(`missing ${input}`);
	const bundle = await rolldown({ input, external: EXTERNAL });
	try {
		await bundle.write({ file: output, format: "esm" });
	} finally {
		await bundle.close?.();
	}
	const size = readFileSync(output).length;
	console.log(`built ${output} (${size} bytes)`);
}

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
	console.error("usage: node scripts/build-plugin-web.mjs <plugin-dir> ...");
	process.exit(2);
}
const rolldown = await loadRolldown();
for (const dir of dirs) await buildPluginDir(rolldown, dir);
