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
import { DialogEscapeProvider, type DialogEscape } from "./dialogEscape.ts";
import { IconButton } from "./IconButton.tsx";
import { dialogDismissAllowed, isDialogOpener, type DialogDismissReason } from "./model.ts";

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
  /** Extra classes for the header row (padding / border per dialog). */
  headerClassName?: string;
  bodyClassName?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** Elements that own the Escape key themselves (a native `<select>` popup, a text field). */
const ESCAPE_OWNER = /^(input|textarea|select)$/i;

function ownsEscape(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!node || typeof node.tagName !== "string") return false;
  return node.isContentEditable || ESCAPE_OWNER.test(node.tagName);
}

/**
 * App-wide dialog shell over shadcn/Radix `Dialog` (Phase 1 kit; the settings
 * page and Start CLI use it since Phase 2c).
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
 *  - Escape never closes while a text field / native `<select>` owns the key
 *    (its own popup consumes it) — the same rule the hand-written dialogs had.
 *  - Focus is trapped inside and returned to the opener on close (Radix
 *    `FocusScope` + `DismissableLayer`), `Escape` is handled by Radix.
 *  - A hover tooltip inside the dialog forwards `Escape` to the dialog instead
 *    of swallowing it (`DialogEscapeProvider` + `IconButton`), so one key press
 *    closes the dialog even while a tooltip is showing.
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
  headerClassName,
  bodyClassName,
  footer,
  children,
}: AppDialogProps) {
  // Focus returns to the control that opened the dialog. Radix `FocusScope`
  // only does that on its own when a `DialogTrigger` exists (`DialogContentModal`
  // preventDefaults `onCloseAutoFocus` and focuses `triggerRef.current`, which is
  // null for the shell's state-driven dialogs), so the opener is captured here —
  // the same contract the hand-written modals had (`SettingsDialog` gear, header
  // `Start CLI` button).
  //
  // Captured **during render**, before React commits the subtree: a dialog whose
  // body has `<Input autoFocus />` (`StartCliDialog`) moves focus in at commit
  // (`commitMount` runs before layout *and* passive effects), so any effect would
  // already read the dialog's own field as `document.activeElement` and then
  // refuse to restore focus on close (the opener was gone → focus fell to
  // `<body>`). The guard excludes `body` and anything already inside a dialog
  // content, so a re-render can never overwrite the real opener.
  const openerRef = React.useRef<HTMLElement | null>(null);
  if (open && openerRef.current === null && typeof document !== "undefined") {
    const active = document.activeElement;
    if (active instanceof HTMLElement && isDialogOpener(active)) openerRef.current = active;
  }
  React.useEffect(() => {
    if (!open) return;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [open]);
  // Close requests from the close button and from a tooltip's Escape all pass
  // through here so `busy` is honoured once for every path.
  const requestClose = React.useCallback(
    (reason: DialogDismissReason) => {
      if (dialogDismissAllowed({ busy, reason })) onOpenChange(false);
    },
    [busy, onOpenChange],
  );
  const escapeForwarder = React.useMemo<DialogEscape>(
    () => ({ closeFromTooltip: () => requestClose("escape") }),
    [requestClose],
  );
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
        className={className}
        onCloseAutoFocus={(event) => {
          // `DialogContentModal` would focus its (absent) trigger; the opener is
          // restored by the effect above instead.
          event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          // A text field or a native `<select>` popup keeps the key for itself.
          if (ownsEscape(event.target) || !dialogDismissAllowed({ busy, reason: "escape" })) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (!dialogDismissAllowed({ busy, reason: "outside" })) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (!dialogDismissAllowed({ busy, reason: "outside" })) event.preventDefault();
        }}
      >
        <DialogEscapeProvider value={escapeForwarder}>
          <DialogHeader className={headerClassName}>
            <div className="flex items-center gap-2">
              {title !== undefined && (
                <DialogTitle
                  id={titleId}
                  className="min-w-0 flex-1 text-[15px] leading-[1.35] font-semibold break-words"
                >
                  {title}
                </DialogTitle>
              )}
              <IconButton
                label={closeLabel}
                tooltip={`${closeLabel} (Esc)`}
                icon={<X />}
                variant="ghost"
                size="icon-sm"
                className="ml-auto shrink-0"
                disabled={busy}
                onClick={() => requestClose("close")}
              />
            </div>
            {description !== undefined && (
              <DialogDescription id={descriptionId}>
                {description}
              </DialogDescription>
            )}
          </DialogHeader>
          <div className={bodyClassName}>{children}</div>
          {footer ? <DialogFooter>{footer}</DialogFooter> : null}
        </DialogEscapeProvider>
      </DialogContent>
    </Dialog>
  );
}
