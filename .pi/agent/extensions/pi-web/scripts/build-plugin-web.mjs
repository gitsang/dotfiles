#!/usr/bin/env node
/**
 * Builds a pi-web plugin's web facet: `<plugin-dir>/web.tsx` -> `<plugin-dir>/web.js`.
 *
 * Shared React platform modules are externalized so the browser import map
 * supplied by pi-web resolves them to the host's single React instance.
 * Everything else is bundled into the plugin's single ES module, including the
 * host's vendored shadcn/ui + kit components and their dependencies (radix-ui,
 * cn, class-variance-authority, lucide-react, …): a plugin that imports
 * `@/components/ui/button.tsx` still ships one self-contained `web.js`.
 *
 * Three build inputs are wired here (see `PIWEB_PLUGIN_SPEC.md` → "Web facet"):
 *
 *  1. `resolve.alias["@"]` -> `pi-web/web/src`, the alias host sources use
 *     (`components.json`), so a plugin imports the very same `ui/*` / `kit/*`
 *     modules the shell renders instead of copying them.
 *  2. `resolve.modules` gets the host's `node_modules` as a fallback, so a bare
 *     import in a plugin (`lucide-react`, `cn`, …) resolves even though the
 *     plugin directory has no `node_modules` of its own.
 *  3. `.css` imports: Tailwind CSS v4 compiled with the host's own Tailwind
 *     (`pi-web/web/node_modules/tailwindcss`) and returned as a string
 *     (`export default "<css>"`), so a plugin imports its stylesheet like any
 *     other module and renders it into its own `<style>` element. The host's
 *     `web/node_modules` is the only place Tailwind lives; nothing here reads or
 *     writes the host stylesheet.
 *
 * Usage: node scripts/build-plugin-web.mjs <plugin-dir> [more-plugin-dirs...]
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_WEB_DIR = resolve(HERE, "../web");
const HOST_SRC_DIR = join(HOST_WEB_DIR, "src");
const ROLLDOWN_ENTRY = resolve(HOST_WEB_DIR, "node_modules/rolldown/dist/index.mjs");
const TAILWIND_NODE_ENTRY = resolve(HOST_WEB_DIR, "node_modules/@tailwindcss/node/dist/index.mjs");
const TAILWIND_OXIDE_ENTRY = resolve(HOST_WEB_DIR, "node_modules/@tailwindcss/oxide/index.js");

/** The browser import map's modules: the only specifiers kept external. */
export const EXTERNAL = [/^react$/, /^react\//, /^react-dom$/, /^react-dom\//];

/** Resolves bare stylesheet specifiers against the *host's* dependencies. */
const hostRequire = createRequire(join(HOST_WEB_DIR, "package.json"));

export async function loadRolldown() {
	if (!existsSync(ROLLDOWN_ENTRY)) {
		throw new Error(`rolldown not found at ${ROLLDOWN_ENTRY}; run npm install in pi-web/web first`);
	}
	const mod = await import(pathToFileURL(ROLLDOWN_ENTRY).href);
	if (typeof mod.rolldown !== "function") throw new Error("rolldown API missing");
	return mod.rolldown;
}

/**
 * Tailwind resolves `@import "tailwindcss"` (and `tw-animate-css`,
 * `shadcn/tailwind.css`, …) with Node's resolution from the stylesheet's own
 * directory. A plugin directory has no `node_modules`, so bare ids are resolved
 * from the host's `pi-web/web` package instead; relative ids stay with
 * Tailwind's own resolver.
 *
 * `tailwindcss` resolves to its JS entry through `require.resolve`, so the
 * candidates also try the `index.css` / `style.css` entry the way the host's
 * `@tailwindcss/vite` resolver does (via the `style` export condition).
 */
function resolveHostStylesheet(id) {
	if (id.startsWith(".") || id.startsWith("/")) return undefined;
	for (const candidate of [id, `${id}/index.css`, `${id}/style.css`]) {
		let path;
		try {
			path = hostRequire.resolve(candidate);
		} catch {
			continue;
		}
		if (path.endsWith(".css")) return path;
	}
	return undefined;
}

/**
 * Compile one Tailwind v4 stylesheet (a plugin's `web.css`) to the CSS string
 * that is inlined into `web.js`.
 *
 * Mirrors what `@tailwindcss/vite` does for a production build: `compile` the
 * stylesheet with the host's Tailwind, scan the sources the compiled sheet
 * declares (`@source`; `source(none)` in the sheet disables the implicit
 * "walk the project root" default), build the utilities for the candidates
 * found, then minify with the same `optimize` helper Vite uses.
 *
 * Deterministic: same sources in, byte-identical CSS out.
 */
export async function compilePluginCss(cssPath) {
	const path = resolve(cssPath);
	if (!existsSync(path)) throw new Error(`missing ${path}`);
	if (!existsSync(TAILWIND_NODE_ENTRY)) {
		throw new Error(`tailwindcss not found at ${TAILWIND_NODE_ENTRY}; run npm install in pi-web/web first`);
	}
	const [node, oxide] = await Promise.all([
		import(pathToFileURL(TAILWIND_NODE_ENTRY).href),
		import(pathToFileURL(TAILWIND_OXIDE_ENTRY).href),
	]);
	const compile = node.compile;
	const optimize = node.optimize;
	const Scanner = oxide.Scanner ?? oxide.default?.Scanner;
	if (typeof compile !== "function" || typeof Scanner !== "function") throw new Error("tailwindcss API missing");

	const compiler = await compile(readFileSync(path, "utf8"), {
		base: dirname(path),
		from: path,
		onDependency: () => {},
		customCssResolver: async (id) => resolveHostStylesheet(id),
	});
	// The candidate sources: the sheet's own `@source` globs, plus the implicit
	// root (`root === "none"` means the sheet opted out with `source(none)`).
	const root =
		compiler.root === "none"
			? []
			: compiler.root === null
				? [{ base: dirname(path), pattern: "**/*", negated: false }]
				: [{ ...compiler.root, negated: false }];
	const scanner = new Scanner({ sources: [...root, ...compiler.sources] });
	const css = compiler.build(scanner.scan());
	return typeof optimize === "function" ? optimize(css, { minify: true }).code : css;
}

/**
 * A `.css` import becomes `export default "<compiled css>"`.
 *
 * Rolldown itself refuses `.css` modules (its experimental CSS bundling was
 * removed), so the import is rewritten to a virtual id first and only then
 * loaded as JavaScript; the extension no longer reaches Rolldown's module-type
 * sniffing.
 */
const CSS_VIRTUAL_PREFIX = "\0pi-web-plugin-css:";
/** Keeps the virtual id from ending in `.css`, which Rolldown would reject again. */
const CSS_VIRTUAL_SUFFIX = "?plugin-css";

function pluginCssPlugin() {
	return {
		name: "pi-web-plugin-css",
		resolveId(source, importer) {
			const file = source.split("?")[0];
			if (!file.endsWith(".css")) return null;
			const path = file.startsWith("/") ? file : importer === undefined ? undefined : resolve(dirname(importer), file);
			if (path === undefined || !existsSync(path)) return null;
			return CSS_VIRTUAL_PREFIX + path + CSS_VIRTUAL_SUFFIX;
		},
		async load(id) {
			if (!id.startsWith(CSS_VIRTUAL_PREFIX)) return null;
			const path = id.slice(CSS_VIRTUAL_PREFIX.length, -CSS_VIRTUAL_SUFFIX.length);
			const css = await compilePluginCss(path);
			return `export default ${JSON.stringify(css)};`;
		},
	};
}

export async function buildPluginDir(rolldown, rawDir) {
	const dir = resolve(rawDir);
	const input = join(dir, "web.tsx");
	const output = join(dir, "web.js");
	if (!existsSync(input)) throw new Error(`missing ${input}`);
	const bundle = await rolldown({
		input,
		external: EXTERNAL,
		plugins: [pluginCssPlugin()],
		resolve: {
			alias: { "@": HOST_SRC_DIR },
			modules: ["node_modules", join(HOST_WEB_DIR, "node_modules")],
		},
		onLog(level, log, defaultHandler) {
			// Every radix-ui entry starts with `"use client"`. A plugin bundle is a
			// plain browser ES module (no RSC), where that directive is a no-op, so
			// the "directive may not be preserved" note is pure noise.
			if (log.code === "MODULE_LEVEL_DIRECTIVE" && log.message.includes('"use client"')) return;
			defaultHandler(level, log);
		},
	});
	try {
		await bundle.write({ file: output, format: "esm" });
	} finally {
		await bundle.close?.();
	}
	const size = readFileSync(output).length;
	console.log(`built ${output} (${size} bytes)`);
}

async function main() {
	const dirs = process.argv.slice(2);
	if (dirs.length === 0) {
		console.error("usage: node scripts/build-plugin-web.mjs <plugin-dir> ...");
		process.exit(2);
	}
	const rolldown = await loadRolldown();
	for (const dir of dirs) await buildPluginDir(rolldown, dir);
}

/**
 * Run the CLI only when this file is the entry point. Both sides are compared
 * after `realpathSync`: Node resolves `import.meta.url` through symlinks while
 * `process.argv[1]` keeps the symlinked spelling, so a symlinked invocation
 * used to exit 0 without building anything.
 */
function isEntryPoint() {
	if (process.argv[1] === undefined) return false;
	try {
		return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	}
}

if (isEntryPoint()) {
	await main();
}
