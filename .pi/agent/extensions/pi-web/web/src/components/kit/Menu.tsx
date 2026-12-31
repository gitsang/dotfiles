import * as React from "react";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Btn } from "./Btn.tsx";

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
 * Radix `DropdownMenu` wrapper for the unfiltered selector menus
 * (`components/Selectors.tsx` → `ThinkingMenu`). It keeps the semantics the
 * hand-written `components/Menu.tsx` provides (`aria-haspopup="menu"`,
 * `aria-expanded`, `role="menu"` / `role="menuitem"`, `aria-current`, Escape and
 * outside-click dismissal, `onOpenChange`) and adds Radix's viewport collision +
 * focus management, so `popover.ts` / `fitPopoverLeft` are no longer needed for
 * menus. A menu with a filter field keeps the `Popover` + cmdk `Command` shell
 * (`components/Menu.tsx`, the shadcn Combobox recipe) instead: Radix
 * `DropdownMenu` owns type-ahead, which would steal the filter keystrokes.
 *
 * The trigger is the kit `Btn`, so it keeps the shell's 30px desktop / ≥40px
 * touch box (`[data-kit="btn"]`); the panel is named after `title` (Radix sets
 * no name) and keeps the 10px viewport gap `POPOVER_VIEWPORT_MARGIN`.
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
        <Btn
          variant="outline"
          size="sm"
          className={cn("kit-menu-trigger gap-1.5 px-2.5 font-normal text-muted-foreground", className)}
          disabled={disabled}
          title={title}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <span className="kit-menu-trigger-label truncate">{label}</span>
          <ChevronDown className={cn("kit-menu-chevron size-3 shrink-0", open && "open")} aria-hidden="true" />
        </Btn>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side={side}
        aria-label={title}
        collisionPadding={10}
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
