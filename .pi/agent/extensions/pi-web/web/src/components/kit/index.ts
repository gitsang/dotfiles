/**
 * Phase 1 kit barrel: the thin, typed wrappers every page migrates onto.
 *
 * `IconButton` (icon-only shadcn Button + Radix Tooltip), `Btn` (text Button),
 * `AppDialog` (Dialog with explicit `aria-modal` + busy-safe dismissal),
 * `KitMenu` (Radix DropdownMenu), `Field` (label/hint/error layout).
 * The toast bridge lives in `src/components/Toasts.tsx` (+ `src/toast.ts`).
 */
export { Btn, buttonVariants, type BtnProps, type BtnSize, type BtnVariant } from "./Btn.tsx";
export { IconButton, type IconButtonProps } from "./IconButton.tsx";
export { AppDialog, type AppDialogProps } from "./Dialog.tsx";
export { Field, type FieldProps } from "./Field.tsx";
export { KitMenu, KitMenuItem, KitMenuLabel, KitMenuSeparator, type KitMenuItemProps, type KitMenuProps } from "./Menu.tsx";
export { iconButtonAria, tooltipEnabled, dialogDismissAllowed, TOOLTIP_DELAY_MS } from "./model.ts";
export type { DialogDismissReason, KitSize, KitVariant } from "./model.ts";
