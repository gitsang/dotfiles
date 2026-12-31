import * as React from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface KitMenuProps {
  /** Trigger label (a chip-style dropdown button). */
  label: React.ReactNode;
  title?: string;
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  /** Called whenever the menu opens or closes (same contract as `components/Menu.tsx`). */
  onOpenChange?: (open: boolean) => void;
  /** Item render prop; call `close()` from an item to dismiss the menu. */
  children: (close: () => void) => React.ReactNode;
}

/**
 * Radix `DropdownMenu` wrapper for the Phase 2a rollout. It keeps the semantics
 * the hand-written `components/Menu.tsx` provides (`aria-haspopup="menu"`,
 * `aria-expanded`, `role="menu"` / `role="menuitem"`, `aria-current`, Escape and
 * outside-click dismissal, `onOpenChange`) and adds Radix's viewport collision +
 * focus management, so `popover.ts` / `fitPopoverLeft` are no longer needed for
 * menus.
 *
 * Phase 1 only ships the wrapper: `components/Menu.tsx` and the existing
 * `.menu-pop` CSS stay in place and Selectors/Composer migrate in 2a (which
 * also extends the shell's Escape shield from `.menu-pop` to `[role="menu"]`).
 */
export function KitMenu({
  label,
  title,
  disabled,
  className,
  contentClassName,
  align = "end",
  side = "bottom",
  onOpenChange,
  children,
}: KitMenuProps) {
  const [open, setOpen] = React.useState(false);
  const change = React.useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const close = React.useCallback(() => change(false), [change]);
  return (
    <DropdownMenu open={open} onOpenChange={change} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn("kit-menu-trigger", className)}
          disabled={disabled}
          title={title}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <span className="kit-menu-trigger-label">{label}</span>
          <ChevronDown className={cn("kit-menu-chevron", open && "open")} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side={side}
        aria-label={title}
        className={cn("kit-menu-content", contentClassName)}
      >
        {children(close)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface KitMenuItemProps extends React.ComponentProps<typeof DropdownMenuItem> {
  /** Highlight the current choice (`data-active`). */
  active?: boolean;
  /** Marks the item as the current choice (`aria-current="true"`). */
  current?: boolean;
}

/** `role="menuitem"` entry for `KitMenu` (shadcn `DropdownMenuItem`). */
export function KitMenuItem({ active, current, className, ...props }: KitMenuItemProps) {
  return (
    <DropdownMenuItem
      data-active={active ? "true" : undefined}
      aria-current={current ? "true" : undefined}
      className={cn("kit-menu-item", active && "active", className)}
      {...props}
    />
  );
}

export { DropdownMenuLabel as KitMenuLabel, DropdownMenuSeparator as KitMenuSeparator };
