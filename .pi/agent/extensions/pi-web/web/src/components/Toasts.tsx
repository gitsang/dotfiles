import { toast as sonner } from "sonner";
import { toastDurationMs, toastKey, toastVariant, type ToastKind } from "../toast.ts";

/**
 * Toast bridge (Phase 1): rendering moved to sonner's `<Toaster />` (mounted in
 * `main.tsx` next to the app, themed from `data-theme` by `ui/sonner.tsx`).
 * This module only maps a pi-web toast onto sonner's API; the dedupe window
 * (`TOAST_DEDUPE_MS` + `isDuplicateToast`) stays in `App.tsx` / `lifecycle.ts`.
 *
 * Accessibility: sonner renders a `section[aria-live="polite"]` region
 * (`aria-relevant="additions text"`) around the toast list, and the optional
 * close button is labelled, so announcements keep working without the old
 * `.toasts` `role="status"` container.
 */
export type { Toast, ToastKind } from "../toast.ts";
export { TOAST_DURATION_MS, toastDurationMs, toastKey, toastVariant } from "../toast.ts";

/**
 * Show (or replace, by `key`) a toast. `key` defaults to `kind:text` so a
 * repeated toast updates the existing one instead of stacking a duplicate.
 */
export function showToast(kind: ToastKind, text: string, key: string = toastKey(kind, text)): void {
  const variant = toastVariant(kind);
  sonner[variant](text, { id: key, duration: toastDurationMs(kind) });
}

/** Dismiss a toast by the key it was shown with. */
export function dismissToast(key: string): void {
  sonner.dismiss(key);
}
