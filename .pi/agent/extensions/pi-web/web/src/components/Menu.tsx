import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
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
 * Click-to-open dropdown anchored to a chip trigger, built on Radix
 * `Popover` (Phase 2a). Compared to the hand-written dropdown it replaces:
 *
 *  - the panel is portaled to `document.body` (`data-slot="popover-content"`),
 *    so no ancestor (`overflow: hidden`, the composer dock, the narrow header)
 *    can clip it; Popper flips it upward in the composer and shifts it inside
 *    the viewport — that replaces `popover.ts` / `fitPopoverLeft` and the
 *    `.menu-pop` CSS anchoring (`position: absolute; right: 0; …`);
 *  - `role="menu"` + `role="menuitem"` items keep the shell contract: the
 *    Escape shield in `App.tsx` yields to `[role="menu"], [aria-modal="true"]`,
 *    so Escape closes the menu first and never the drawer / main view;
 *  - the panel is named after the trigger `title` (`aria-label`), which is the
 *    only text describing what the menu lists (Radix Popover sets no name);
 *  - Escape and outside clicks dismiss it (`DismissableLayer`) and focus goes
 *    back to the trigger (`onCloseAutoFocus`), which keeps `aria-haspopup` /
 *    `aria-expanded` up to date;
 *  - unlike Radix `DropdownMenu` there is no typeahead, so a filter `Input`
 *    inside the panel keeps every keystroke (the model picker filters on it).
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
        role="menu"
        aria-label={title}
        align="end"
        side="bottom"
        sideOffset={6}
        collisionPadding={10}
        className="max-h-[330px] w-auto min-w-[230px] max-w-[min(340px,86vw)] flex-col gap-px overflow-y-auto p-1.5"
      >
        {children(() => change(false))}
      </PopoverContent>
    </Popover>
  );
}

export function MenuItem({
  active,
  disabled,
  title,
  current,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  /** Marks the item as the current choice of the menu (`aria-current`). */
  current?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-current={current ? "true" : undefined}
      data-active={active ? "true" : undefined}
      className="kit-menu-item flex min-h-7 w-full items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-left text-[12.5px] text-foreground outline-none select-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50"
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
