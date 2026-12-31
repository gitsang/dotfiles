import * as React from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { KitSize, KitVariant } from "./model.ts";

export { Button, buttonVariants };

/** Text button sizes (icon-only sizes live on `IconButton`). */
export type BtnSize = Extract<KitSize, "default" | "sm" | "lg">;
export type BtnVariant = KitVariant;

export interface BtnProps extends Omit<React.ComponentProps<"button">, "children"> {
  variant?: BtnVariant;
  size?: BtnSize;
  asChild?: boolean;
  children?: React.ReactNode;
}

/**
 * Text button wrapper over shadcn `Button`: same variants (`default` = accent
 * primary, `outline`, `secondary`, `ghost`, `destructive`, `link`), the same
 * radius/typography/focus ring and the same `data-kit="btn"` hit box (30px
 * desktop / ≥40px touch, see `src/styles.css`).
 *
 * Text buttons are kept only where the label is the content (dialog confirm /
 * cancel, destructive/verbose actions such as "Close session" alternatives or
 * "Click to load full output"). Everything icon-only uses `IconButton`.
 */
export function Btn({
  variant = "secondary",
  size = "sm",
  asChild = false,
  className,
  type = "button",
  ...rest
}: BtnProps) {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      asChild={asChild}
      data-kit="btn"
      className={cn("kit-btn", className)}
      {...rest}
    />
  );
}
