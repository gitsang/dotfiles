/**
 * Build-infrastructure contract for the kanban plugin's Tailwind CSS source
 * (`web.css`) — Phase K1 (shadcn rewrite, infrastructure only).
 *
 * The board page itself is still the hand-written `const CSS` in `web.tsx`;
 * what is pinned here is the *source* the migration consumes and the build
 * plumbing that turns it into a bundle:
 *
 *   1. `web.css` is a self-contained Tailwind v4 sheet that imports the host's
 *      `tailwindcss` / `tw-animate-css` / `shadcn/tailwind.css`, keys `dark:` on
 *      `[data-theme="dark"]` (pi-web's single theme switch) and scans exactly
 *      the plugin's own markup plus the host-vendored `ui/*` / `kit/*`
 *      components it renders;
 *   2. it declares no colour of its own: the `@theme inline` block is a mirror
 *      of the host's bridge (`pi-web/web/src/styles.css`), every value one
 *      `var(--host-token)`, so both themes stay driven by the host palette;
 *   3. `pi-web/scripts/build-plugin-web.mjs` compiles that sheet with the host's
 *      Tailwind and can bundle a plugin that imports host `ui/*` / `kit/*`
 *      components into one ES module whose only external is the browser import
 *      map (`react`, `react/jsx-runtime`, `react-dom`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HERE = import.meta.dirname;
const CSS_PATH = join(HERE, "web.css");
const HOST_CSS_PATH = resolve(HERE, "../../../pi-web/web/src/styles.css");
const BUILD_SCRIPT = resolve(HERE, "../../../pi-web/scripts/build-plugin-web.mjs");

const SOURCE = readFileSync(CSS_PATH, "utf8");
/**
 * The sheet without its (line-leading) comments: the docstrings name tokens,
 * imports and even a `*.tsx` glob, which would confuse the checks below.
 */
const CODE = SOURCE.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "");
const HOST_CSS = readFileSync(HOST_CSS_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first `<at-rule> … { … }` block, braces balanced. */
function blockOf(css: string, header: RegExp): string {
	const match = header.exec(css);
	assert.ok(match, `missing ${header}`);
	const open = css.indexOf("{", match.index + match[0].length - 1);
	let depth = 0;
	for (let index = open; index < css.length; index += 1) {
		if (css[index] === "{") depth += 1;
		else if (css[index] === "}") {
			depth -= 1;
			if (depth === 0) return css.slice(open + 1, index);
		}
	}
	throw new Error(`unterminated block ${header}`);
}

/** `--name: value;` declarations of a CSS fragment (name without `--`). */
function declarations(body: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) out.set(match[1], match[2].trim());
	return out;
}

/** Custom properties the host stylesheet declares anywhere (its `--*` palette). */
function hostTokenNames(css: string): Set<string> {
	return new Set([...declarations(css).keys()]);
}

test("web.css is a Tailwind v4 sheet over the host's shadcn stylesheets with the data-theme dark variant", () => {
	assert.ok(CODE.includes('@import "tailwindcss" source(none);'), "tailwindcss must be imported with source(none)");
	assert.ok(CODE.includes('@import "tw-animate-css";'), "tw-animate-css import is missing");
	assert.ok(CODE.includes('@import "shadcn/tailwind.css";'), "shadcn/tailwind.css import is missing");
	// `source(none)` + explicit `@source`: the plugin directory has no vite root,
	// so the implicit "walk the project" default would scan tests and dotfiles.
	assert.ok(
		CODE.includes('@custom-variant dark (&:where([data-theme="dark"] *, [data-theme="dark"]));'),
		"dark: must key on pi-web's root data-theme attribute, never a .dark class",
	);
	assert.ok(CODE.includes('@source "./*.tsx";'), "the plugin's own markup (*.tsx in this directory) must be scanned");
	assert.ok(CODE.includes("components/ui") && CODE.includes("components/kit"), "host ui/* and kit/* must be scanned");

	// every @source target must exist (a renamed component directory is a typo)
	const sources = [...CODE.matchAll(/@source\s+"([^"]+)"/g)].map((match) => match[1]);
	assert.ok(sources.length >= 3, "expected the plugin markup plus the host ui/kit @source lines");
	for (const source of sources) {
		const dir = resolve(HERE, source.replace(/\/?\*.*$/, ""));
		assert.ok(existsSync(dir), `@source ${source} does not exist`);
	}
	// the glob really covers this plugin's facet (not the sibling sidebar plugin)
	assert.ok(sources.some((source) => source.endsWith("*.tsx")), "expected a *.tsx glob over this directory");
	assert.ok(existsSync(join(HERE, "web.tsx")), "the kanban plugin's web.tsx is missing");
});

test("the @theme inline bridge mirrors the host bridge and declares no colour of its own", () => {
	const host = declarations(blockOf(HOST_CSS, /@theme inline\s*\{/));
	const plugin = declarations(blockOf(CODE, /@theme inline\s*\{/));
	assert.ok(host.size > 40, "host @theme inline bridge was parsed from styles.css");
	assert.deepEqual(
		[...plugin.entries()],
		[...host.entries()],
		"web.css @theme inline must mirror pi-web/web/src/styles.css",
	);

	const hostTokens = hostTokenNames(HOST_CSS);
	for (const [name, value] of plugin) {
		// one host token per value — no fallback, no literal
		const single = /^var\((--[a-z0-9-]+)\)$/.exec(value);
		const scaled = /^calc\(var\((--[a-z0-9-]+)\) \* [0-9.]+\)$/.exec(value);
		assert.ok(single !== null || scaled !== null, `${name}: value must be a single host token, got ${value}`);
		const referenced = (single ?? scaled)![1];
		assert.ok(hostTokens.has(referenced), `${name} references ${referenced}, which the host does not declare`);
	}

	// nothing else in the sheet declares a custom property: the plugin owns no
	// palette, it only reads the host's
	const withoutBridge = CODE.replace(/@theme inline\s*\{[\s\S]*?\n\}/, "");
	assert.deepEqual([...declarations(withoutBridge).keys()], [], "web.css must not declare its own custom properties");

	// no colour literal anywhere (host tokens are the single source of truth)
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(CODE), false, "hard-coded hex colour in web.css");
	assert.equal(/\b(?:rgba?|hsla?|oklch|oklab)\(/.test(CODE), false, "hard-coded colour function in web.css");
});

test("compilePluginCss compiles web.css with the host's Tailwind (bridged utilities + dark variant, no palette)", async () => {
	const { compilePluginCss } = await import(BUILD_SCRIPT);
	const css = await compilePluginCss(CSS_PATH);
	assert.ok(css.length > 1000, "compiled CSS is suspiciously small");
	assert.ok(css.includes("tailwindcss v4"), "expected Tailwind's banner in the output");
	assert.ok(css.includes("@layer utilities"), "utility layer missing");

	// utilities carry the host's tokens (`inline` substitution), both light + dark
	assert.ok(css.includes("background-color:var(--accent)"), "primary utilities must resolve to var(--accent)");
	assert.ok(css.includes("border-radius:calc(var(--radius)"), "radius utilities must ride the host --radius scale");
	assert.ok(css.includes("[data-theme=dark]"), "dark: utilities must target pi-web's data-theme attribute");
	// the host-vendored components were scanned (their classes are in the sheet)
	assert.ok(css.includes(".bg-primary"), "host ui/* class names were not picked up by @source");

	// and the plugin still declares no colour of its own
	for (const token of ["--bg:", "--text:", "--accent:", "--border:", "--red:"]) {
		assert.equal(css.includes(token), false, `compiled CSS declares the host palette token ${token}`);
	}
});

test("the build helper bundles a plugin that imports host ui/kit components and a Tailwind sheet into one ES module", async () => {
	const { buildPluginDir, loadRolldown } = await import(BUILD_SCRIPT);
	const dir = mkdtempSync(join(tmpdir(), "pi-plugin-web-k1-"));
	try {
		writeFileSync(
			join(dir, "web.tsx"),
			[
				'import { useState } from "react";',
				'import { Plus } from "lucide-react";',
				'import { Button } from "@/components/ui/button.tsx";',
				'import { IconButton } from "@/components/kit/IconButton.tsx";',
				'import tailwindCss from ' + JSON.stringify(CSS_PATH) + ";",
				"export function Demo() {",
				"  const [open, setOpen] = useState(false);",
				'  return <div className="flex gap-2"><Button onClick={() => setOpen(true)}><Plus /> Add</Button>',
				'    <IconButton label="Add" icon={<Plus />} /><style>{tailwindCss}</style></div>;',
				"}",
				"export async function activate(): Promise<() => void> { return () => {}; }",
				"",
			].join("\n"),
		);
		await buildPluginDir(await loadRolldown(), dir);
		const bundle = readFileSync(join(dir, "web.js"), "utf8");

		// the shared platform modules stay external (browser import map)
		const specifiers = [...bundle.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
		assert.ok(specifiers.length > 0, "bundle has no imports at all");
		for (const specifier of specifiers) {
			assert.match(specifier, /^react($|\/)|^react-dom($|\/)/, `unexpected external import ${specifier}`);
		}
		assert.ok(specifiers.includes("react"), "react must stay external");
		assert.ok(specifiers.includes("react/jsx-runtime"), "react/jsx-runtime must stay external");

		// radix-ui / lucide / cn / cva are bundled, not imported
		for (const name of ["radix-ui", "lucide-react", "class-variance-authority", "@radix-ui", "cn"]) {
			assert.equal(
				new RegExp(`from\\s+"${name.replace(/[/@-]/g, "\\$&")}`).test(bundle),
				false,
				`${name} must be bundled, not left as an import`,
			);
		}
		assert.ok(bundle.includes("data-radix") || bundle.includes("Primitive"), "radix primitives were not bundled");
		assert.ok(bundle.includes('require("react")') === false, "no CJS react require in the bundle");

		// no node builtins in the browser facet
		assert.equal(/from\s+"node:/.test(bundle), false, "bundle must not import node builtins");

		// the compiled stylesheet is embedded as a module string
		assert.ok(bundle.includes("@layer utilities"), "compiled Tailwind CSS missing from the bundle");

		// the plugin contract still exports `activate`
		assert.match(bundle, /export\s*\{[^}]*\bactivate\b/, "activate must stay exported");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
