/**
 * pi-web preload extension (P1 UI surfaces).
 *
 * pi loads global extensions in directory order; extensions that set a custom
 * footer/header/widget during their own `session_start` may run before the main
 * `pi-web` extension installs its surface wrapper. This tiny extension loads
 * first (leading `0-` in the filename) and records those calls with the same
 * tracker/renderers the main extension uses. The main extension adopts the
 * recorded surfaces (`takeEarlySurfaces`) and replaces this wrapper via the
 * shared restore map, so `/reload` never stacks wrappers.
 *
 * The original ctx.ui methods are always called: the terminal TUI is unchanged.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./pi-web/config.ts";
import {
	EARLY_SURFACES_SYMBOL,
	hasInstalledSurfaceBridge,
	installUiSurfaceBridge,
	UiSurfaceTracker,
	type UiSurfaceEmitter,
	type UiSurfaceTarget,
} from "./pi-web/ui-surfaces.ts";

const NOOP_EMIT: UiSurfaceEmitter = {
	notice: () => {},
	status: () => {},
	widget: () => {},
	header: () => {},
	footer: () => {},
	windowTitle: () => {},
	editorText: () => {},
};

export default function piWebPreload(pi: ExtensionAPI): void {
	let restore: (() => void) | null = null;

	pi.on("session_start", (_event, ctx) => {
		try {
			if (process.env.PI_WEB_DISABLE === "1") return;
			const loaded = loadConfig({ env: process.env });
			if (!loaded.config.enabled || loaded.config.uiPrompt === "off") return;
			if (ctx.mode !== "tui" || !ctx.hasUI) return;
			const ui = ctx.ui as unknown;
			if (typeof ui !== "object" || ui === null) return;
			// If the main pi-web extension already wrapped this ui (unusual load order), do nothing.
			if (hasInstalledSurfaceBridge(ui)) return;
			const tracker = new UiSurfaceTracker({
				sessionId: "early",
				emit: NOOP_EMIT,
				getTheme: () => {
					try {
						return (ui as { theme?: unknown }).theme;
					} catch {
						return undefined;
					}
				},
			});
			const r = installUiSurfaceBridge(ui as UiSurfaceTarget, { tracker });
			if (!r) return;
			restore = r;
			const holder = globalThis as unknown as Record<symbol, unknown>;
			holder[EARLY_SURFACES_SYMBOL] = { ui, tracker, restore: r, at: Date.now() };
		} catch {
			// Never break startup; the main extension installs the wrapper too.
		}
	});

	pi.on("session_shutdown", () => {
		try {
			const holder = globalThis as unknown as Record<symbol, { restore?: unknown } | undefined>;
			const hub = holder[EARLY_SURFACES_SYMBOL];
			if (hub && hub.restore === restore) delete holder[EARLY_SURFACES_SYMBOL];
			const r = restore;
			restore = null;
			// The restore function only puts back wrappers that are still ours, so
			// calling it after the main extension replaced them is a no-op.
			r?.();
		} catch {
			// ignore
		}
	});
}
