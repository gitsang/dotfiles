/**
 * Pure helpers for the `main` slot (main view: a plugin contribution that
 * **replaces the session window** instead of docking next to it).
 *
 * No React / DOM imports, so `node --test` can run this module directly with
 * type stripping. `App.tsx` owns the state and the Escape/selection effects;
 * `MainView.tsx` renders the host chrome around the contribution.
 */
import type { SlotContribution } from "./registry.ts";

/** Host chrome class names of an active main view (kept here so tests can pin them). */
export const MAIN_VIEW_CLASS = "main-view";
export const MAIN_VIEW_HEADER_CLASS = "main-view-header";
export const MAIN_VIEW_TITLE_CLASS = "main-view-title";
export const MAIN_VIEW_BODY_CLASS = "main-view-body";
export const MAIN_VIEW_BACK_CLASS = "main-view-back";
/** Label of the host-rendered "leave the main view" button. */
export const MAIN_VIEW_BACK_LABEL = "Back to session";

/**
 * The main view that is actually shown: `requested` only while a contribution
 * with that id is registered. A request for an id that no plugin contributed
 * (plugin unloaded, typo, stale button) renders the session window instead of
 * an empty takeover — and `view.id` reports `null` so launcher buttons do not
 * show an "open" state they cannot leave.
 */
export function resolveActiveMainView(
  requested: string | null,
  contributions: readonly SlotContribution[],
): string | null {
  if (requested === null) return null;
  return contributions.some((entry) => entry.id === requested) ? requested : null;
}

/**
 * `host.view.toggle(id)` semantics: open `id`, or close it when it is already
 * the active main view. `current` is the resolved id (`null` when none).
 */
export function toggleMainViewId(current: string | null, id: string): string | null {
  return current === id ? null : id;
}
