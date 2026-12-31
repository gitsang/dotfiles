import * as React from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDialogEscape } from "./dialogEscape.ts";
import { iconButtonAria, TOOLTIP_DELAY_MS, tooltipEnabled, type KitSize, type KitVariant } from "./model.ts";
import { useCoarsePointer } from "./useCoarsePointer.ts";

export interface IconButtonProps extends Omit<React.ComponentProps<"button">, "aria-label" | "children"> {
  /**
   * Required accessible name (`aria-label`). It is also the tooltip text unless
   * `tooltip` overrides it — a tooltip is never the only name, and on touch
   * devices (no tooltip) the aria-label is all assistive tech gets.
   */
  label: string;
  /** Lucide icon element; `children` works as an alias. */
  icon?: React.ReactNode;
  children?: React.ReactNode;
  /** Tooltip content override; `false` turns the tooltip off (aria-label stays). */
  tooltip?: React.ReactNode | false;
  /** Toggle state → `aria-pressed` (omitted when undefined). */
  pressed?: boolean;
  /** shadcn Button variant (default `ghost`, the shell's icon-button look). */
  variant?: KitVariant;
  /** shadcn Button size (default `icon`); `[data-kit="icon-btn"]` pins the hit box. */
  size?: KitSize;
  /** Forwarded to `ui/button` for `<a>`-style icon actions. */
  asChild?: boolean;
  /** Tooltip side (default `top`). */
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
}

/**
 * Icon-only action button: shadcn `Button` (unified radius / size / variant /
 * focus-visible ring / disabled / aria-pressed) wrapped in a Radix `Tooltip`.
 *
 *  - `label` is required and becomes the `aria-label`; the tooltip repeats it
 *    (or `tooltip` when the visible hint is longer, e.g. "Settings (Ctrl+,)").
 *  - Touch devices (`pointer: coarse`) get no tooltip, only the aria-label.
 *  - Disabled triggers skip the tooltip root entirely.
 *  - Native `title` is intentionally not set (it would double the tooltip).
 *
 * S1 (Phase 2c) — the tooltip is a **hover-only** affordance, controlled by
 * `hoverOpen`:
 *  - It opens on `pointerenter` after `TOOLTIP_DELAY_MS` and closes on
 *    `pointerleave` / `pointerdown` / `click`. Radix's own open-on-focus is
 *    deliberately ignored (no `onOpenChange`), so tabbing to a button — or
 *    focus returning to the gear after a dialog closes — never opens a
 *    tooltip that would swallow the next `Escape` in its `DismissableLayer`.
 *  - Inside an `AppDialog`, `Escape` while the tooltip is showing is forwarded
 *    to the dialog (`useDialogEscape`), so one `Escape` closes the dialog.
 */
export function IconButton({
  label,
  icon,
  children,
  tooltip,
  pressed,
  variant = "ghost",
  size = "icon",
  asChild = false,
  side = "top",
  sideOffset = 6,
  className,
  disabled,
  type = "button",
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onClick,
  ...rest
}: IconButtonProps) {
  const coarsePointer = useCoarsePointer();
  const dialogEscape = useDialogEscape();
  const [hoverOpen, setHoverOpen] = React.useState(false);
  const openTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const showTooltip = tooltipEnabled({ coarsePointer, disabled, tooltip: tooltip !== false });

  const cancelPendingOpen = React.useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);
  const closeTooltip = React.useCallback(() => {
    cancelPendingOpen();
    setHoverOpen(false);
  }, [cancelPendingOpen]);
  React.useEffect(() => cancelPendingOpen, [cancelPendingOpen]);
  // A tooltip that is no longer allowed (touch, disabled, opted out) must not
  // stay open when the trigger flips.
  React.useEffect(() => {
    if (!showTooltip) closeTooltip();
  }, [showTooltip, closeTooltip]);

  const button = (
    <Button
      type={type}
      variant={variant}
      size={size}
      asChild={asChild}
      disabled={disabled}
      data-kit="icon-btn"
      className={className}
      {...iconButtonAria(label, pressed)}
      {...rest}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (!showTooltip || event.pointerType === "touch") return;
        cancelPendingOpen();
        openTimerRef.current = setTimeout(() => {
          openTimerRef.current = null;
          setHoverOpen(true);
        }, TOOLTIP_DELAY_MS);
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        if (showTooltip) closeTooltip();
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (showTooltip) closeTooltip();
      }}
      onClick={(event) => {
        onClick?.(event);
        if (showTooltip) closeTooltip();
      }}
    >
      {children ?? icon}
    </Button>
  );
  if (!showTooltip) return button;
  return (
    <Tooltip open={hoverOpen}>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side={side}
        sideOffset={sideOffset}
        className="data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0 data-[state=instant-open]:zoom-in-95"
        onEscapeKeyDown={(event) => {
          // Escape always dismisses the hover tooltip. (Radix's own `onDismiss`
          // only calls `setOpen(false)`, which is a no-op while `open` is
          // controlled by `hoverOpen`.)
          setHoverOpen(false);
          // Outside a dialog Radix keeps handling the key (preventDefault +
          // onDismiss), so the shell's Escape handlers stay out of it.
          if (!dialogEscape) return;
          // Inside a modal the tooltip is the top `DismissableLayer` and would
          // swallow the key: forward it so the dialog closes on the same press
          // (the dialog still applies its own `busy` rule).
          event.preventDefault();
          dialogEscape.closeFromTooltip();
        }}
      >
        {tooltip ?? label}
      </TooltipContent>
    </Tooltip>
  );
}
