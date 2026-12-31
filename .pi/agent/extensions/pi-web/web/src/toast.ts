/**
 * Toast presentation model (pure, node-testable).
 *
 * Phase 1 swapped the hand-written `.toasts` rendering for sonner
 * (`<Toaster />` in `main.tsx`, `showToast` in `components/Toasts.tsx`). What
 * stays untouched is the notification policy:
 *  - identical `kind:text` within `TOAST_DEDUPE_MS` (lifecycle.ts) is one toast;
 *  - info/success auto-dismiss after 3.5s, errors stay 6.5s;
 *  - `ToastKind` / `Toast` stay exported for callers (`Sidebar`, plugins host).
 */

export type ToastKind = "error" | "info" | "success";

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

/** Auto-dismiss window per kind (errors stay long enough to be read/retried). */
export const TOAST_DURATION_MS: Readonly<Record<ToastKind, number>> = {
  error: 6500,
  info: 3500,
  success: 3500,
};

/** Dedupe key: same kind + same text collapses inside the dedupe window. */
export function toastKey(kind: ToastKind, text: string): string {
  return `${kind}\u0000${text}`;
}

/** Auto-dismiss duration for a kind (ms). */
export function toastDurationMs(kind: ToastKind): number {
  return TOAST_DURATION_MS[kind];
}

/** pi-web toast kinds map 1:1 onto sonner's semantic variants. */
export function toastVariant(kind: ToastKind): "error" | "info" | "success" {
  return kind;
}
