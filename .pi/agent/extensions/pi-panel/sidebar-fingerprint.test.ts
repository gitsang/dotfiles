/**
 * The daemon code fingerprint (`sidebarCodeFingerprint`) is only useful if it
 * covers EVERY module the daemon loads: a loaded module missing from
 * `SIDEBAR_CODE_MODULES` means editing it never restarts the sidebar, which is
 * the stale-daemon bug the fingerprint exists to prevent.
 *
 * These tests walk the real import graph starting at the daemon entry
 * (`sidebar-cli.ts`) and assert the module list covers it, then exercise the
 * fingerprint itself on a throwaway module layout (never the real files).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SIDEBAR_CODE_MODULES, sidebarCodeFingerprint } from "./sidebar-protocol.ts";

const PANEL_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Runtime (non-type-only) relative imports of one module. `import type` and
 * inline `type` specifiers are erased by the loader, so those edges do not
 * exist at runtime and must not be fingerprinted.
 */
function runtimeImports(source: string): string[] {
	const withoutTypeImports = source.replace(/import\s+type\s[\s\S]*?from\s*"[^"]+"\s*;/g, "");
	const withoutTypeSpecifiers = withoutTypeImports.replace(/\btype\s+[A-Za-z_$][\w$]*\s*(,|\})/g, "$1");
	const found: string[] = [];
	for (const match of withoutTypeSpecifiers.matchAll(/from\s*"(\.[^"]*)"/g)) {
		const specifier = match[1];
		if (specifier !== undefined) found.push(specifier);
	}
	return found;
}

/** The daemon's runtime module closure, as paths relative to the pi-panel dir. */
function daemonImportClosure(): string[] {
	const seen = new Set<string>();
	const queue = ["sidebar-cli.ts"];
	while (queue.length > 0) {
		const file = queue.pop() as string;
		if (seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(join(PANEL_DIR, file), "utf8");
		for (const specifier of runtimeImports(source)) {
			const resolved = relative(PANEL_DIR, resolve(PANEL_DIR, dirname(file), specifier));
			// Stay inside the sidebar's own dirs: pi-status modules it imports count too.
			if (resolved.startsWith("node:") || (resolved.startsWith("..") && !resolved.startsWith("../pi-status/"))) {
				continue;
			}
			if (!seen.has(resolved)) queue.push(resolved);
		}
	}
	return [...seen].sort();
}

test("SIDEBAR_CODE_MODULES covers the daemon's whole runtime import graph", () => {
	const closure = daemonImportClosure();
	const listed = new Set(SIDEBAR_CODE_MODULES);
	const missing = closure.filter((file) => !listed.has(file));
	assert.deepEqual(missing, [], `modules the daemon loads but the fingerprint ignores: ${missing.join(", ")}`);
	// The entry and the protocol/state/input modules the daemon imports directly
	// are covered too (a regression list, so a refactor cannot silently drop them).
	for (const file of [
		"sidebar-cli.ts",
		"sidebar-daemon.ts",
		"sidebar-protocol.ts",
		"sidebar-state.ts",
		"sidebar-input.ts",
		"sidebar-viewer.ts",
		"sidebar-resize.ts",
		"sidebar-paint.ts",
		"sidebar.ts",
		"lead.ts",
		"../pi-status/aggregate.ts",
		"../pi-status/store.ts",
		"../pi-status/pi-state-frames.ts",
	]) {
		assert.ok(listed.has(file), `${file} must be part of the code fingerprint`);
	}
	// Every listed module exists on disk: a rename must fail here, not silently
	// turn into a permanent "missing" marker in the hash.
	for (const file of SIDEBAR_CODE_MODULES) {
		assert.ok(statSync(join(PANEL_DIR, file)).size > 0, `${file} must exist next to ${PANEL_DIR}`);
	}
});

test("sidebarCodeFingerprint follows the mtime+size of the covered modules only", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-panel-fingerprint-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const panel = join(root, "panel");
	const status = join(root, "pi-status");
	mkdirSync(panel, { recursive: true });
	mkdirSync(status, { recursive: true });
	const write = (path: string, body: string, mtimeMs: number): void => {
		writeFileSync(path, body, "utf8");
		utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
	};
	for (const file of SIDEBAR_CODE_MODULES) {
		const path = join(panel, file);
		write(path, `// ${file}\nexport const x = 1;\n`, 1_700_000_000_000);
	}

	const baseline = sidebarCodeFingerprint(panel);
	assert.equal(baseline, sidebarCodeFingerprint(panel), "stable while nothing changes");

	// An unrelated file (docs, another extension, ...) never moves the fingerprint:
	// a checkout that does not touch daemon code must not restart the sidebar.
	write(join(panel, "README.md"), "# changed\n", 1_700_000_000_100);
	mkdirSync(join(panel, "kanban"), { recursive: true });
	write(join(panel, "kanban", "store.ts"), "export const changed = 1;\n", 1_700_000_000_100);
	write(join(status, "render.ts"), "export const changed = 1;\n", 1_700_000_000_100);
	assert.equal(sidebarCodeFingerprint(panel), baseline);

	// Editing any covered module changes it — including the ones the daemon only
	// reaches through another import (sidebar-input.ts, sidebar-protocol.ts, ...).
	for (const file of ["sidebar-input.ts", "sidebar-protocol.ts", "sidebar-viewer.ts", "sidebar-resize.ts", "sidebar.ts", "../pi-status/aggregate.ts"]) {
		const path = join(panel, file);
		const before = sidebarCodeFingerprint(panel);
		write(path, `// ${file}\nexport const x = 22;\n`, 1_700_000_000_000); // size changed
		const bySize = sidebarCodeFingerprint(panel);
		assert.notEqual(bySize, before, `${file}: a content change must move the fingerprint`);
		write(path, `// ${file}\nexport const x = 1;\n`, 1_700_000_000_000);
		assert.equal(sidebarCodeFingerprint(panel), before, `${file}: restoring the file restores the fingerprint`);
		write(path, `// ${file}\nexport const x = 1;\n`, 1_700_000_000_500); // mtime only
		assert.notEqual(sidebarCodeFingerprint(panel), before, `${file}: an mtime change must move the fingerprint`);
		write(path, `// ${file}\nexport const x = 1;\n`, 1_700_000_000_000);
	}

	// A missing module contributes a stable marker instead of throwing.
	rmSync(join(panel, "sidebar.ts"));
	const withMissing = sidebarCodeFingerprint(panel);
	assert.equal(withMissing, sidebarCodeFingerprint(panel));
	assert.notEqual(withMissing, baseline);
});
