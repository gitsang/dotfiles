import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Command } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Btn } from "./kit/Btn.tsx";
import { cn } from "@/lib/utils";

export interface MenuProps {
  label: ReactNode;
  title?: string;
  disabled?: boolean;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  children: (close: () => void) => ReactNode;
}

/**
 * The **filtered** picker panel (the shadcn Combobox recipe: Radix `Popover` +
 * cmdk `Command`). Menus without a filter field use the kit `KitMenu`
 * (Radix `DropdownMenu`, `kit/Menu.tsx`) instead.
 *
 * What stays from the hand-written menu this replaces:
 *
 *  - the panel is portaled to `document.body` (`data-slot="popover-content"`),
 *    so no ancestor (`overflow: hidden`, the composer dock, the narrow header)
 *    can clip it; Popper flips it upward in the composer and shifts it inside
 *    the viewport with the 10px gap `POPOVER_VIEWPORT_MARGIN` promised
 *    (`collisionPadding={10}`), which is why `popover.ts` / `fitPopoverLeft`
 *    are not wired into any component;
 *  - the panel is a named `group` (`aria-label={title}`) holding cmdk's
 *    `combobox` (`CommandInput`) + `listbox` / `option` rows (`CommandList`).
 *    It deliberately does NOT claim `role="menu"`: ARIA forbids a combobox /
 *    listbox inside a menu (axe `aria-required-children`), and the unfiltered
 *    path (`ThinkingMenu`) is the kit `KitMenu` — a real Radix menu. The shell
 *    Escape / Ctrl+, shields in `App.tsx` therefore yield to `[role="menu"]`,
 *    `[aria-modal="true"]` and this panel's `[data-slot="popover-content"]`, so
 *    one Escape closes the picker first and never the drawer / main view;
 *  - Escape and outside clicks dismiss it (`DismissableLayer`) and focus goes
 *    back to the trigger, which keeps `aria-haspopup` / `aria-expanded` up to
 *    date;
 *  - the trigger is the kit `Btn`, so it keeps the 30px desktop / ≥40px touch
 *    box (`[data-kit="btn"]`) and the chevron rotation hook.
 *
 * The panel deliberately does NOT set `role="dialog"` and is non-modal, so it
 * never counts as an `[aria-modal="true"]` overlay.
 */
export function Menu({ label, title, disabled, className, onOpenChange, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const change = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Btn
          variant="outline"
          size="sm"
          className={cn("kit-menu-trigger max-w-[240px] gap-1.5 px-2.5 font-normal text-muted-foreground", className)}
          disabled={disabled}
          title={title}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <span className="kit-menu-trigger-label truncate">{label}</span>
          <ChevronDown className={cn("kit-menu-chevron size-3 shrink-0", open && "open")} aria-hidden="true" />
        </Btn>
      </PopoverTrigger>
      <PopoverContent
        role="group"
        aria-label={title}
        align="end"
        side="bottom"
        sideOffset={6}
        collisionPadding={10}
        className="max-h-[330px] w-auto min-w-[230px] max-w-[min(340px,86vw)] flex-col gap-px overflow-y-auto p-1.5"
      >
        {/* cmdk's root is a plain div (no role): the panel group is named, the
            cmdk list owns the listbox / option semantics. The popover panel
            scrolls, so cmdk's own `size-full` / `overflow-hidden` box is
            neutralised here. */}
        <Command
          shouldFilter={false}
          className="h-auto w-full gap-0 overflow-visible rounded-none bg-transparent p-0"
        >
          {children(() => change(false))}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
