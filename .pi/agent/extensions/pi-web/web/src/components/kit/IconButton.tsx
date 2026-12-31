import * as React from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { iconButtonAria, tooltipEnabled, type KitSize, type KitVariant } from "./model.ts";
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
  /** shadcn Button size (default `icon`); `.kit-icon-btn` pins the hit box. */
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
 * Needs the `TooltipProvider` mounted in `main.tsx`.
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
  ...rest
}: IconButtonProps) {
  const coarsePointer = useCoarsePointer();
  const button = (
    <Button
      type={type}
      variant={variant}
      size={size}
      asChild={asChild}
      disabled={disabled}
      data-kit="icon-btn"
      className={cn("kit-icon-btn", className)}
      {...iconButtonAria(label, pressed)}
      {...rest}
    >
      {children ?? icon}
    </Button>
  );
  if (!tooltipEnabled({ coarsePointer, disabled, tooltip: tooltip !== false })) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={sideOffset}>
        {tooltip ?? label}
      </TooltipContent>
    </Tooltip>
  );
}
