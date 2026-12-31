import * as React from "react";
import { X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { IconButton } from "./IconButton.tsx";
import { dialogDismissAllowed } from "./model.ts";

export interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** id of the heading element (`DialogTitle` gets it, content points at it). */
  titleId?: string;
  /** id of the description element (`aria-describedby`). */
  descriptionId?: string;
  /** Visible heading; rendered as `DialogTitle` when provided. */
  title?: React.ReactNode;
  /** Optional description under the heading. */
  description?: React.ReactNode;
  /** In-flight action: Escape / outside click / the close button are ignored. */
  busy?: boolean;
  /** Accessible name of the close icon button (default `Close`). */
  closeLabel?: string;
  className?: string;
  bodyClassName?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * App-wide dialog shell over shadcn/Radix `Dialog` (Phase 1 kit; page shells
 * migrate onto it in Phase 2c).
 *
 * Contract kept from the hand-written modals:
 *  - `role="dialog"` + **explicit** `aria-modal="true"`: Radix sets
 *    `role="dialog"` on the content but does NOT set `aria-modal`, and the
 *    shell's Escape handlers (`App.tsx` → `querySelector('[aria-modal="true"]')`)
 *    rely on it to back off while a dialog is open. Radix portals the content
 *    to `document.body`, so the selector still finds it.
 *  - `aria-labelledby` / `aria-describedby` point at the rendered
 *    `titleId` / `descriptionId`.
 *  - Escape, outside click, and the close icon button all go through
 *    `onOpenChange(false)`; while `busy` every path is swallowed (and the
 *    close button is disabled).
 *  - Focus is trapped inside and returned to the opener on close (Radix
 *    `FocusScope` + `DismissableLayer`), `Escape` is handled by Radix.
 *  - The close control is the shared `IconButton` (lucide `X`, tooltip
 *    "Close" / label + `(Esc)`).
 */
export function AppDialog({
  open,
  onOpenChange,
  titleId,
  descriptionId,
  title,
  description,
  busy = false,
  closeLabel = "Close",
  className,
  bodyClassName,
  footer,
  children,
}: AppDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !dialogDismissAllowed({ busy, reason: "escape" })) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        showCloseButton={false}
        className={cn("kit-dialog", className)}
        onEscapeKeyDown={(event) => {
          if (!dialogDismissAllowed({ busy, reason: "escape" })) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (!dialogDismissAllowed({ busy, reason: "outside" })) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (!dialogDismissAllowed({ busy, reason: "outside" })) event.preventDefault();
        }}
      >
        <DialogHeader className="kit-dialog-header">
          {title !== undefined && (
            <DialogTitle id={titleId} className="kit-dialog-title">
              {title}
            </DialogTitle>
          )}
          {description !== undefined && (
            <DialogDescription id={descriptionId} className="kit-dialog-description">
              {description}
            </DialogDescription>
          )}
          <IconButton
            label={closeLabel}
            tooltip={`${closeLabel} (Esc)`}
            icon={<X />}
            variant="ghost"
            size="icon-sm"
            className="kit-dialog-close"
            disabled={busy}
            onClick={() => {
              if (dialogDismissAllowed({ busy, reason: "close" })) onOpenChange(false);
            }}
          />
        </DialogHeader>
        <div className={cn("kit-dialog-body", bodyClassName)}>{children}</div>
        {footer ? <DialogFooter className="kit-dialog-footer">{footer}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}
