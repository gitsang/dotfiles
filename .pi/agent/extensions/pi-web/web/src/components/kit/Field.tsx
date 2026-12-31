import * as React from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export interface FieldProps extends Omit<React.ComponentProps<"div">, "children"> {
  /** Visible label text (shadcn `Label`, wired to the control via `htmlFor`). */
  label: React.ReactNode;
  htmlFor?: string;
  /** Helper text under the control. */
  hint?: React.ReactNode;
  /** Error text under the control (`role="alert"`, destructive colour). */
  error?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Form field layout (label above, hint/error below) for the dialog forms that
 * migrate in Phase 2c (`StartCliDialog`, `ImportDialog`, settings).
 */
export function Field({ label, htmlFor, hint, error, className, children, ...props }: FieldProps) {
  return (
    <div data-slot="field" className={cn("kit-field", className)} {...props}>
      <Label htmlFor={htmlFor} className="kit-field-label">
        {label}
      </Label>
      {children}
      {hint ? <p className="kit-field-hint">{hint}</p> : null}
      {error ? (
        <p className="kit-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
