/**
 * pi-status/footer-bridge — in-process bridge to pi's FooterDataProvider.
 *
 * `renderLines()` reads two things from `footerData`: `footer.branch` (git branch) and
 * `ext-status` modules (service-tier, orchestrate, pi-auto-title, metrics-today-* …) via
 * `footerData.getExtensionStatuses()`. Pi only hands a FooterDataProvider to the factory
 * passed to `ctx.ui.setFooter()` — so the footer shell (pi-statusline) owns it, and another
 * consumer in the same process (pi-panel's card publisher, which renders the same lines for
 * the tmux sidebar) would see the branch and every `ext-status` module as empty.
 *
 * pi-statusline publishes its FooterDataProvider here (`setFooterDataProvider` in the footer
 * factory, `clearFooterDataProvider` on dispose / toggle-off); pi-panel passes `footerDataShim()`
 * to renderLines(). With no footer shell installed the bridge is empty and the modules stay
 * blank, exactly as before.
 *
 * The slot lives on `globalThis` under a `Symbol.for` key, NOT in a module variable: pi loads
 * every extension with its own jiti instance and `moduleCache: false`, so `pi-statusline` and
 * `pi-panel` each evaluate their own copy of this file (see "Shared kernel state" in README).
 */

type StatusMap = Map<string, string>;

/** The bits of pi's ReadonlyFooterDataProvider render.ts consumes. */
export interface FooterDataLike {
	getExtensionStatuses?(): StatusMap | undefined;
	getGitBranch?(): string | null | undefined;
}

const SLOT = Symbol.for("pi-status.footer-bridge.v1");

interface BridgeSlot {
	provider: FooterDataLike | null;
}

function slot(): BridgeSlot {
	const g = globalThis as unknown as Record<symbol, BridgeSlot | undefined>;
	let s = g[SLOT];
	if (!s) {
		s = { provider: null };
		g[SLOT] = s;
	}
	return s;
}

const EMPTY: StatusMap = new Map();

/** Publish the footer's data provider (owner: pi-statusline's footer factory). */
export function setFooterDataProvider(next: FooterDataLike | null): void {
	slot().provider = next;
}

/** Drop the provider, but only if it is still the one given (guards a stale dispose). */
export function clearFooterDataProvider(prev: FooterDataLike | null): void {
	const s = slot();
	if (s.provider === prev) s.provider = null;
}

/** Current extension statuses (a fresh Map per call); empty when no footer shell is installed. */
export function readExtensionStatuses(): StatusMap {
	try {
		return slot().provider?.getExtensionStatuses?.() ?? EMPTY;
	} catch {
		return EMPTY;
	}
}

/** Current git branch as the footer sees it, or null. */
export function readFooterBranch(): string | null {
	try {
		return slot().provider?.getGitBranch?.() ?? null;
	} catch {
		return null;
	}
}

/** Shim for renderLines()'s footerData argument (pi-panel cards). */
export function footerDataShim(): FooterDataLike {
	return {
		getExtensionStatuses: () => readExtensionStatuses(),
		getGitBranch: () => readFooterBranch(),
	};
}
