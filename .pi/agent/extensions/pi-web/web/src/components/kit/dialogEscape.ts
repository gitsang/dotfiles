import { createContext, useContext } from "react";

/**
 * Escape forwarding for portaled hover tooltips (S1 fix, Phase 2c).
 *
 * A Radix `Tooltip` renders its content in its own `DismissableLayer`, which
 * mounts *above* the modal `Dialog` it was opened from. `DismissableLayer`
 * only lets the highest layer act on `Escape`, so an open tooltip used to
 * swallow the key: the first `Escape` closed only the tooltip and the dialog
 * stayed open.
 *
 * `AppDialog` provides this context; `IconButton`'s tooltip content consumes it
 * and, while a modal is open, closes the tooltip *and* asks that dialog to
 * close (the dialog still applies its own `busy` rule). Outside a dialog the
 * context is `null` and Radix's default tooltip dismiss applies unchanged.
 */
export interface DialogEscape {
  /** Close the dialog this tooltip was opened from (honours `busy`). */
  closeFromTooltip: () => void;
}

const DialogEscapeContext = createContext<DialogEscape | null>(null);

export const DialogEscapeProvider = DialogEscapeContext.Provider;

/** The enclosing `AppDialog`'s Escape forwarder, or `null` outside a dialog. */
export function useDialogEscape(): DialogEscape | null {
  return useContext(DialogEscapeContext);
}
