import { useState } from "react";
import { Btn } from "./kit/Btn.tsx";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";

export interface LoginProps {
  onSubmit: (password: string) => void | Promise<void>;
  busy: boolean;
  error: string | null;
  passwordRequired?: boolean;
}

/**
 * Password gate of the daemon (`phase === "login"`). shadcn `Input` + kit
 * `Btn` inside a centred `Card` over the accent/info glow. The password field
 * is 16px on narrow layouts (`[data-slot="input"]` in the ≤820px block of
 * `styles.css`), so iOS does not zoom the page when it takes focus.
 *
 * The backdrop is two layers: `bg-background` carries the surface colour
 * (`--bg`) and `bg-[radial-gradient(…)]` the glows (`--glow-accent` /
 * `--glow-info`). A colour token must NOT sit inside the gradient value list —
 * `radial-gradient(…)` is a `<image>`, so a bare `var(--bg)` there invalidates
 * the whole `background-image` declaration (the glow would silently disappear).
 */
export function Login({ onSubmit, busy, error, passwordRequired = true }: LoginProps) {
  const [password, setPassword] = useState("");

  return (
    <div className="flex min-h-full items-center justify-center overflow-y-auto bg-background bg-[radial-gradient(900px_500px_at_20%_-10%,var(--glow-accent),transparent_60%),radial-gradient(700px_400px_at_110%_110%,var(--glow-info),transparent_60%)] p-6">
      <Card className="w-[min(380px,100%)] gap-3 rounded-[14px] border border-border px-6 pt-[26px] pb-5 shadow-[var(--shadow-card)] ring-0">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            void onSubmit(password);
          }}
        >
          <div className="inline-flex items-center gap-2 font-semibold tracking-[0.01em]">
            <span className="inline-flex size-[30px] items-center justify-center rounded-[9px] bg-primary text-[19px] leading-none font-bold text-primary-foreground">
              π
            </span>
            <span className="text-[19px] font-semibold">pi-web</span>
          </div>
          <h1 className="mt-1.5 text-[17px] font-semibold">Sign in</h1>
          <p className="text-[13px] text-muted-foreground">
            {passwordRequired
              ? "Enter the pi-web daemon password to continue."
              : "The daemon has no password configured. Continue to open the dashboard."}
          </p>
          {passwordRequired && (
            <Input
              className="mt-1 h-9 px-2.5 text-[13px]"
              type="password"
              name="password"
              autoFocus
              autoComplete="current-password"
              placeholder="Password"
              aria-label="Password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
          )}
          {error && (
            <div
              className="rounded-[7px] border border-destructive-border bg-destructive-soft px-2.5 py-2 text-[12.5px] text-destructive-foreground-strong"
              role="alert"
            >
              {error}
            </div>
          )}
          <Btn type="submit" variant="default" size="default" className="w-full" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Btn>
          <p className="mt-0.5 text-center text-[11.5px] text-faint">Password cookie auth · local daemon only</p>
        </form>
      </Card>
    </div>
  );
}
