/**
 * Pure model behind `src/components/kit/*` (no React, no DOM) so `node --test`
 * can pin the wrapper contracts without a `.tsx` import:
 *
 *  - `IconButton` always carries an accessible name (`aria-label` from
 *    `label`) and only claims a toggle state (`aria-pressed`) when asked.
 *  - Tooltips are a hover affordance: hidden on touch devices and disabled
 *    triggers (`aria-label` stays either way).
 *  - `AppDialog` is modal by contract (the shell's Escape handlers check
 *    `[aria-modal="true"]`) and every dismiss path is swallowed while busy.
 */

/** Icon/menu button variants the kit exposes (subset of `ui/button.tsx`). */
export type KitVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";

/** Button sizes the kit exposes (icon-only sizes + text sizes). */
export type KitSize = "default" | "sm" | "lg" | "icon" | "icon-sm" | "icon-lg";

/** Focus/hover delay for the shared `TooltipProvider` (main.tsx). */
export const TOOLTIP_DELAY_MS = 300;

/**
 * Accessible attributes for an icon-only button. `label` is required (the
 * tooltip is a mouse affordance, never the accessible name) and `aria-pressed`
 * is emitted only when the caller actually has a toggle state.
 */
export function iconButtonAria(
  label: string,
  pressed?: boolean,
): { "aria-label": string; "aria-pressed"?: boolean } {
  const trimmed = label.trim();
  if (trimmed.length === 0) throw new Error("IconButton: `label` must be a non-empty accessible name");
  return pressed === undefined
    ? { "aria-label": trimmed }
    : { "aria-label": trimmed, "aria-pressed": pressed };
}

/**
 * Whether an `IconButton` renders a tooltip at all:
 *  - touch-primary devices (`pointer: coarse`) get the `aria-label` only;
 *  - a disabled trigger never opens one (Radix skips disabled triggers, so the
 *    tooltip root is not mounted at all);
 *  - `tooltip={false}` opts out explicitly.
 */
export function tooltipEnabled(options: { coarsePointer: boolean; disabled?: boolean; tooltip?: boolean }): boolean {
  const { coarsePointer, disabled = false, tooltip = true } = options;
  return tooltip && !coarsePointer && !disabled;
}

export type DialogDismissReason = "escape" | "outside" | "close";

/**
 * `AppDialog` dismiss policy: while an action is in flight (`busy`), Escape,
 * outside clicks and the close button are all ignored so the dialog cannot be
 * abandoned mid-request. Otherwise every path closes it.
 */
export function dialogDismissAllowed(options: { busy?: boolean; reason: DialogDismissReason }): boolean {
  return !options.busy;
}
